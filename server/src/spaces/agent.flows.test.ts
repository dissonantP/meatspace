import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentSession,
  type ChatItem,
  InboxEntry,
  Space,
  type SpaceState,
  SpaceTree,
  SpaceWithState,
  WhatsNewList,
} from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { afterEach, expect, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import type { HostAgents } from "../agents/host-agents";
import { remoteHost } from "../agents/hosts";
import { AgentManager } from "../agents/manager";
import { Registry } from "../agents/registry";
import { fakeAgentCommand } from "../agents/testing/fake";
import { createApp } from "../app";
import { ScriptToken } from "../auth/script-token";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { Chain } from "../chain/chain";
import { InboxStore } from "../chain/inbox";
import { InstructionsStore } from "../instructions/store";
import { chatOnly } from "../machines/levels";
import { listenScriptSocket, scriptSocketPath } from "../net/script-socket";
import { RoleStore } from "../roles/store";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { SpaceAgents } from "./agent";
import { SpaceFolders } from "./folders";
import { SpaceStore } from "./store";
import { SpaceUpdates } from "./updates";

// The task's user flows for a space's agent, through the HTTP API with the fake ACP agent, here
// and on another host ("box", which runs the same fake agent).

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);

const stops: (() => unknown)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const stop of stops.splice(0)) await stop();
});

function makeServer() {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-space-flows-"));
  const roles = new RoleStore(join(dir, "claude", "agents"), dir);
  const activity = new ActivityLog(dir);
  const command = fakeAgentCommand(dir);
  const boxRoot = join(dir, "box");
  mkdirSync(boxRoot);
  // "pi2" runs the fake agent too, but only while this file exists, as a host that can go offline.
  const pi2Online = join(dir, "pi2-online");
  const agents = new AgentManager({
    registry: new Registry(dir),
    roles,
    roots: [dir],
    command,
    hosts: {
      box: remoteHost({ level: "chat-only", command: [command.command, ...command.args], roots: [boxRoot] }),
      pi2: remoteHost({
        level: "chat-only",
        command: [
          "sh",
          "-c",
          'test -e "$0" || exit 255; shift; exec "$@"',
          pi2Online,
          "--",
          command.command,
          ...command.args,
        ],
        roots: [boxRoot],
      }),
    },
    record: activity.record,
    history: (id) => activity.events(id),
  });
  stops.push(() => agents.close());
  const inbox = new InboxStore(dir);
  const store = new SpaceStore(dir, () => ({}));
  const folders = new SpaceFolders(store, {
    attachments: join(dir, "attachments"),
    root: () => join(dir, "spaces"),
    resolveFolder: (path, host) => agents.resolveFolder(path, host),
    checkHost: (host) => agents.checkHost(host),
    remote: (host) => agents.remoteFolders(host),
  });
  const chain = new Chain({ spaces: store, agents, inbox, record: activity.record, levels: chatOnly() });
  stops.push(chain.start());
  const spaceAgents = new SpaceAgents({
    spaces: store,
    agents,
    chain,
    updates: new SpaceUpdates(dir, store, agents),
    folderOf: (id) => folders.agentFolder(id),
    attachmentsDir: (id) => folders.attachmentsDir(id),
  });
  const scriptToken = new ScriptToken(dir);
  const app = createApp({
    auth,
    scriptToken,
    agents,
    roles,
    inbox,
    activity,
    instructions: new InstructionsStore(join(dir, "claude")),
    chain,
    spaces: { store, folders },
    spaceAgents,
    terminals: new FakeTerminalBackend(),
  });
  const scriptServer = listenScriptSocket(dir, scriptToken, spaceAgents);
  stops.push(() => scriptServer.close());
  /** A script's post to the script route, with `token` (the right one unless given). */
  const script = (body: unknown, token = readFileSync(join(dir, "script-token"), "utf8").trim()) =>
    app.request("/api/script/inbox", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  /** A call to the API at `path` under /api. */
  const api = (path: string, init: Omit<RequestInit, "body"> & { body?: unknown } = {}) =>
    app.request(`/api${path}`, {
      ...init,
      headers: { cookie, "content-type": "application/json", ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const call = (path: string, init: Parameters<typeof api>[1] = {}) => api(`/spaces${path}`, init);
  const post = (path: string, body: unknown = {}) => call(path, { method: "POST", body });
  // Sibling names are unique.
  let made = 0;
  const create = async (settings: Record<string, unknown> = {}) => {
    const res = await post("", { name: made++ ? `Builder ${made}` : "Builder", settings });
    expect(res.status).toBe(201);
    return Space.parse(await res.json());
  };
  const agentOf = async (space: Space) => {
    const body = await (await call(`/${space.id}/agent`)).json();
    return body === null ? null : AgentSession.parse(body);
  };
  const until = (space: Space, done: (s: AgentSession) => boolean) =>
    vi.waitFor(
      async () => {
        const session = await agentOf(space);
        if (!session || !done(session)) throw new Error(`agent is ${session?.state}`);
        return session;
      },
      { timeout: 10_000, interval: 20 },
    );
  const reply = (space: Space, text: string) =>
    vi.waitFor(
      async () => {
        const session = await agentOf(space);
        const last = session && agents.lastMessage(session.id);
        if (session?.state !== "idle" || !last?.includes(text)) throw new Error(`last reply: ${last}`);
        return last;
      },
      { timeout: 10_000, interval: 20 },
    );
  const agentsOf = (space: Space) => agents.list().filter((a) => a.spaceId === space.id);
  const stateOf = async (space: Space) => SpaceWithState.parse(await (await call(`/${space.id}`)).json());
  /** Waits for the space to be in `state`, and returns it. */
  const untilState = (space: Space, state: SpaceState) =>
    vi.waitFor(
      async () => {
        const now = await stateOf(space);
        if (now.state !== state) throw new Error(`space is ${now.state}`);
        return now;
      },
      { timeout: 10_000, interval: 20 },
    );
  const whatsNew = async () => WhatsNewList.parse(await (await call("/whats-new")).json());
  return {
    dir,
    store,
    agents,
    chain,
    boxRoot,
    pi2Online,
    script,
    api,
    call,
    post,
    create,
    agentOf,
    until,
    reply,
    agentsOf,
    stateOf,
    untilState,
    whatsNew,
  };
}

test("a prompt sent after the agent is listed but before it finishes starting waits for it, and goes next", async () => {
  const s = makeServer();
  const space = await s.create({ permissionMode: "plan" });
  // Hold the new session while its permission mode is being set: it's listed by then.
  const release = hold(s.agents, "startIn");

  const first = s.post(`/${space.id}/agent/prompt`, { text: "first" });
  const listed = await vi.waitFor(
    () => {
      const [session] = s.agentsOf(space);
      if (!session) throw new Error("not listed yet");
      return session;
    },
    { timeout: 10_000, interval: 5 },
  );
  expect((await s.agentOf(space))?.id).toBe(listed.id);
  const second = s.post(`/${space.id}/agent/prompt`, { text: "second" });
  release();

  const [a, b] = await Promise.all([first, second]);
  expect([a.status, b.status]).toEqual([202, 202]);
  expect(s.agentsOf(space)).toHaveLength(1);
  expect(await s.reply(space, "second")).toContain("second");
  const session = await s.agentOf(space);
  expect(session?.modes?.currentModeId).toBe("plan");
});

test("a question is answered on the space", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "ask" });
  const { waiting } = await s.until(space, (a) => a.waiting !== undefined);
  if (waiting?.request.kind !== "question") throw new Error("no question");
  const bad = await s.post(`/${space.id}/agent/questions/${waiting.request.requestId}`, {
    action: "accept",
    content: { db: "mysql" },
  });
  expect(bad.status).toBe(400);
  const answer = await s.post(`/${space.id}/agent/questions/${waiting.request.requestId}`, {
    action: "accept",
    content: { db: "pg" },
  });
  expect(answer.status).toBe(204);
  await s.until(space, (a) => a.state === "idle" && a.waiting === undefined);
});

test("an idle agent put to sleep by the sleep check is woken by the next message", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "first" });
  const { id } = await s.until(space, (a) => a.state === "idle");
  expect(await s.agents.sleepIdle(0)).toEqual([id]);
  expect((await s.agentOf(space))?.state).toBe("asleep");
  const res = await s.post(`/${space.id}/agent/prompt`, { text: "again" });
  expect(res.status).toBe(202);
  expect(await s.reply(space, "again")).toContain("again");
  expect(s.agentsOf(space).map((a) => a.id)).toEqual([id]);
});

test("cancel with no turn running, and a queued message after a turn ends normally", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "one" });
  await s.until(space, (a) => a.state === "idle");
  expect((await s.post(`/${space.id}/agent/cancel`)).status).toBe(204);
  await s.post(`/${space.id}/agent/prompt`, { text: "wait" });
  await s.until(space, (a) => a.state === "running");
  const queued = await s.post(`/${space.id}/agent/prompt`, { text: "two" });
  expect(queued.status).toBe(202);
  expect(InboxEntry.parse(await queued.json())).toMatchObject({ text: "two" });
  await s.post(`/${space.id}/agent/cancel`);
  expect(await s.reply(space, "two")).toContain("two");
});

test("moving a queued message changes the order it's delivered in; the ends stay put", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "wait" });
  await s.until(space, (a) => a.state === "running");
  const ids: string[] = [];
  for (const text of ["one", "two", "three"])
    ids.push(InboxEntry.parse(await (await s.post(`/${space.id}/agent/prompt`, { text })).json()).id);
  const order = () => s.chain.waiting(s.agentsOf(space)[0]?.id ?? "").map((e) => e.text);
  const move = (i: number, direction: string) => s.post(`/${space.id}/agent/queue/${ids[i]}/move`, { direction });
  expect((await move(2, "up")).status).toBe(204);
  expect(order()).toEqual(["one", "three", "two"]);
  await move(0, "up");
  await move(1, "down");
  expect(order()).toEqual(["one", "three", "two"]);
  await move(0, "down");
  expect(order()).toEqual(["three", "one", "two"]);
});

test("a space on another host starts its agent there, in its Existing folder", async () => {
  const s = makeServer();
  const space = await s.create({ host: "box", folder: { kind: "existing", path: s.boxRoot } });
  const res = await s.post(`/${space.id}/agent/prompt`, { text: "hello" });
  expect(await res.text()).toBe("");
  expect(res.status).toBe(202);
  const session = await s.until(space, (a) => a.state === "idle");
  expect(session).toMatchObject({ host: "box", cwd: s.boxRoot, spaceId: space.id });
});

test("a space whose host is offline says so, in the tree too, until the host is back", async () => {
  const s = makeServer();
  const space = await s.create({ host: "pi2", folder: { kind: "existing", path: s.boxRoot } });
  const other = await s.create();
  expect(await s.stateOf(space)).not.toHaveProperty("offlineHost");

  // Its agent can't start there: the space shows its host as offline, the others don't.
  expect((await s.post(`/${space.id}/agent/prompt`, { text: "hello" })).status).toBe(502);
  expect(await s.stateOf(space)).toMatchObject({ offlineHost: "pi2" });
  expect(await s.stateOf(other)).not.toHaveProperty("offlineHost");
  const tree = SpaceTree.parse(await (await s.call("")).json());
  expect(tree.children.find((c) => c.id === space.id)).toMatchObject({ offlineHost: "pi2" });

  // The periodic check tries the host again, with nothing waiting for it: still down, then back.
  await s.agents.checkHosts();
  expect(await s.stateOf(space)).toMatchObject({ offlineHost: "pi2" });
  writeFileSync(s.pi2Online, "");
  await s.agents.checkHosts();
  expect(await s.stateOf(space)).not.toHaveProperty("offlineHost");
});

test("a host spaces are on that's down is marked offline by the check, before anything is sent there", async () => {
  const s = makeServer();
  const space = await s.create({ host: "pi2", folder: { kind: "existing", path: s.boxRoot } });
  expect(s.store.hosts()).toEqual(new Set(["pi2"]));
  // Nothing has tried it yet.
  expect(await s.stateOf(space)).not.toHaveProperty("offlineHost");
  await s.agents.checkHosts(s.store.hosts());
  expect(await s.stateOf(space)).toMatchObject({ offlineHost: "pi2" });
  writeFileSync(s.pi2Online, "");
  await s.agents.checkHosts(s.store.hosts());
  expect(await s.stateOf(space)).not.toHaveProperty("offlineHost");
});

test("restart loads an idle agent again from its transcript, keeping its chat; a working one is refused", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "first" });
  const { id } = await s.until(space, (a) => a.state === "idle");
  const load = vi.spyOn(s.agents as unknown as { load: (...args: unknown[]) => Promise<unknown> }, "load");
  const restarted = await s.post(`/${space.id}/agent/restart`);
  expect(restarted.status).toBe(200);
  expect(load).toHaveBeenCalledOnce();
  expect(s.agentsOf(space).map((a) => a.id)).toEqual([id]);
  await s.post(`/${space.id}/agent/prompt`, { text: "again" });
  expect(await s.reply(space, "again")).toContain("again");

  await s.post(`/${space.id}/agent/prompt`, { text: "wait" });
  await s.until(space, (a) => a.state === "running");
  const refused = await s.post(`/${space.id}/agent/restart`);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: "the session is busy: let its turn end or answer it first" });
});

/** Holds calls to the agent manager's private method `name` until the returned release is called. */
function hold(agents: AgentManager, name: "startIn" | "load") {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const manager = agents as unknown as Record<typeof name, (...args: unknown[]) => Promise<unknown>>;
  const original = manager[name].bind(agents);
  vi.spyOn(manager, name).mockImplementation(async (...args) => {
    await gate;
    return original(...args);
  });
  return release;
}

test("states: a working turn is working, then idle; a space with no agent, or one asleep, is idle", async () => {
  const s = makeServer();
  const space = await s.create();
  expect(await s.stateOf(space)).toMatchObject({ state: "idle" });
  expect(await s.stateOf(space)).not.toHaveProperty("agentId");
  // Working from the moment the message is taken, while the agent is still starting.
  const release = hold(s.agents, "startIn");
  const sent = s.post(`/${space.id}/agent/prompt`, { text: "wait" });
  await s.untilState(space, "working");
  release();
  expect((await sent).status).toBe(202);
  await s.until(space, (a) => a.state === "running");
  expect(await s.stateOf(space)).toMatchObject({ state: "working", agentId: expect.any(String) });
  await s.post(`/${space.id}/agent/cancel`);
  await s.untilState(space, "idle");
  await s.agents.sleepIdle(0);
  expect((await s.agentOf(space))?.state).toBe("asleep");
  expect(await s.stateOf(space)).toMatchObject({ state: "idle" });
});

test("states: a permission request blocks the space until it's answered; the tree has each space's state", async () => {
  const s = makeServer();
  const space = await s.create();
  const other = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "tool" });
  const { waiting } = await s.until(space, (a) => a.waiting !== undefined);
  expect(await s.stateOf(space)).toMatchObject({ state: "blocked" });
  const tree = SpaceTree.parse(await (await s.call("")).json());
  expect(tree.state).toBe("idle");
  expect(tree.children.map((c) => [c.id, c.state])).toEqual([
    [space.id, "blocked"],
    [other.id, "idle"],
  ]);
  await s.post(`/${space.id}/agent/permissions/${waiting?.request.requestId}`, { optionId: "allow" });
  await s.untilState(space, "idle");
});

test("states: a killed agent is crashed, with its exit code and time, until it's restarted", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "hello" });
  await s.reply(space, "hello");
  const before = Date.now();
  await s.post(`/${space.id}/agent/prompt`, { text: "crash" });
  const crashed = await vi.waitFor(
    async () => {
      const now = await s.stateOf(space);
      if (now.crash?.exitCode === undefined) throw new Error(`space is ${now.state}`);
      return now;
    },
    { timeout: 10_000, interval: 20 },
  );
  expect(crashed).toMatchObject({ state: "crashed", crash: { exitCode: 1 } });
  expect(Date.parse(crashed.crash?.at as string)).toBeGreaterThanOrEqual(before - 1000);

  // Neither a message nor opening its chat brings it back.
  const refused = await s.post(`/${space.id}/agent/prompt`, { text: "hello again" });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: "the agent crashed: restart it first" });
  const events = await s.call(`/${space.id}/agent/events`);
  expect(events.status).toBe(200);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(await s.stateOf(space)).toMatchObject({ state: "crashed" });
  await events.body?.cancel();

  // Nor does a message waiting in its inbox: it goes once the agent is restarted.
  const { id } = await s.until(space, (a) => a.state === "dead");
  s.chain.send({ to: id, from: null, kind: "user", text: "waited" });
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(await s.stateOf(space)).toMatchObject({ state: "crashed" });

  // Restarting, then idle, still the space's one agent.
  const release = hold(s.agents, "load");
  const restart = s.post(`/${space.id}/agent/restart`);
  await s.untilState(space, "restarting");
  release();
  expect((await restart).status).toBe(200);
  expect(await s.reply(space, "waited")).toContain("waited");
  const idle = await s.untilState(space, "idle");
  expect(idle.crash).toBeUndefined();
  expect(s.agentsOf(space)).toHaveLength(1);
  await s.post(`/${space.id}/agent/prompt`, { text: "back" });
  expect(await s.reply(space, "back")).toContain("back");
});

test("states: an adapter killed from outside is crashed with the signal that ended it, and comes back on restart", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "wait" });
  await s.untilState(space, "working");
  const { hosts } = s.agents as unknown as { hosts: Map<string, HostAgents> };
  const adapter = hosts.get("local")?.cli("claude").process as unknown as ChildProcess;
  expect(adapter.kill("SIGKILL")).toBe(true);
  const crashed = await vi.waitFor(
    async () => {
      const now = await s.stateOf(space);
      if (now.crash?.signal === undefined) throw new Error(`space is ${now.state}`);
      return now;
    },
    { timeout: 10_000, interval: 20 },
  );
  expect(crashed).toMatchObject({ state: "crashed", crash: { signal: "SIGKILL" } });
  expect(crashed.crash?.exitCode).toBeUndefined();
  const tree = SpaceTree.parse(await (await s.call("")).json());
  expect(tree.children[0]).toMatchObject({ id: space.id, state: "crashed", crash: { signal: "SIGKILL" } });
  expect((await s.post(`/${space.id}/agent/restart`)).status).toBe(200);
  await s.untilState(space, "idle");
  await s.post(`/${space.id}/agent/prompt`, { text: "back" });
  expect(await s.reply(space, "back")).toContain("back");
});

test("states: a space's crashed agent stays crashed through the sessions API too, and its wake shows restarting", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "crash" });
  const { id } = await s.until(space, (a) => a.state === "dead");
  const sessions = (path: string, body: unknown = {}) =>
    s.api(`/agents/sessions/${id}${path}`, { method: "POST", body });
  expect((await sessions("/prompt", { text: "hi" })).status).toBe(409);
  expect(await s.stateOf(space)).toMatchObject({ state: "crashed" });
  const release = hold(s.agents, "load");
  const wake = sessions("/wake");
  await s.untilState(space, "restarting");
  release();
  expect((await wake).status).toBe(200);
  await s.untilState(space, "idle");
});

test("new updates: your prompt's turn gives the space new updates until you open it, and they outlast a restart", async () => {
  const s = makeServer();
  const space = await s.create();
  expect(await s.whatsNew()).toEqual([]);
  await s.post(`/${space.id}/agent/prompt`, { text: "hello" });
  await s.reply(space, "hello");
  expect(await s.stateOf(space)).toMatchObject({ state: "idle", newUpdates: true });
  expect(await s.whatsNew()).toMatchObject([{ id: space.id, reason: "new_updates", path: ["Builder"] }]);
  expect(new SpaceUpdates(s.dir, s.store, s.agents).has(space.id)).toBe(true);
  expect((await s.post(`/${space.id}/seen`)).status).toBe(204);
  expect(await s.stateOf(space)).toMatchObject({ newUpdates: false });
  expect(await s.whatsNew()).toEqual([]);
  expect(new SpaceUpdates(s.dir, s.store, s.agents).has(space.id)).toBe(false);
  expect((await s.post("/no-such-space/seen")).status).toBe(404);
});

test("new updates: a turn started by another agent gives them; a task not shown in What's new doesn't", async () => {
  const s = makeServer();
  const space = await s.create();
  const other = await s.create();
  for (const each of [space, other]) {
    await s.post(`/${each.id}/agent/prompt`, { text: "hello" });
    await s.reply(each, "hello");
    await s.post(`/${each.id}/seen`);
  }
  const [to, from] = [(await s.agentOf(space))?.id as string, (await s.agentOf(other))?.id as string];
  s.chain.send({ to, from, kind: "message", text: "from another agent" });
  await s.reply(space, "from another agent");
  expect(await s.whatsNew()).toMatchObject([{ id: space.id, reason: "new_updates" }]);
  await s.post(`/${space.id}/seen`);
  s.chain.send({ to, from: null, kind: "task", task: "t1", showInWhatsNew: false, text: "a quiet task" });
  await s.reply(space, "a quiet task");
  expect(await s.whatsNew()).toEqual([]);
  s.chain.send({ to, from: null, kind: "task", task: "t2", showInWhatsNew: true, text: "a task you see" });
  await s.reply(space, "a task you see");
  expect(await s.whatsNew()).toMatchObject([{ id: space.id, reason: "new_updates" }]);
});

test("new updates: What's new lists blocked and crashed spaces anywhere in the tree, with their reason and path", async () => {
  const s = makeServer();
  const parent = await s.create();
  const res = await s.post("", { name: "Child", parentId: parent.id });
  const child = Space.parse(await res.json());
  // Crashed first: one agent process runs every space on the host, so the crash ends them all.
  await s.post(`/${parent.id}/agent/prompt`, { text: "crash" });
  await s.untilState(parent, "crashed");
  await s.post(`/${child.id}/agent/prompt`, { text: "tool" });
  await s.until(child, (a) => a.waiting !== undefined);
  expect(await s.whatsNew()).toMatchObject([
    { id: parent.id, reason: "crashed", path: ["Builder"] },
    { id: child.id, reason: "blocked", path: ["Builder", "Child"] },
  ]);
});

test("a whitespace-only message is refused and starts no agent; Stop with no body cancels the turn", async () => {
  const s = makeServer();
  const space = await s.create();
  const blank = await s.post(`/${space.id}/agent/prompt`, { text: " \n\t " });
  expect(blank.status).toBe(400);
  expect(await blank.json()).toEqual({ error: "the message is empty" });
  expect(await s.agentOf(space)).toBeNull();

  await s.post(`/${space.id}/agent/prompt`, { text: "wait" });
  await s.until(space, (a) => a.state === "running");
  // As curl or a script sends it: no body, no content type, no browser headers.
  const stop = await s.api(`/spaces/${space.id}/agent/cancel`, { method: "POST", headers: { "content-type": "" } });
  expect(stop.status).toBe(204);
  await s.until(space, (a) => a.state === "idle");
});

test("settings: permission mode and model switch the running agent and carry into a new conversation", async () => {
  const s = makeServer();
  const space = await s.create();
  const patch = (settings: unknown) => s.call(`/${space.id}`, { method: "PATCH", body: { settings } });
  await s.post(`/${space.id}/agent/prompt`, { text: "hello" });
  await s.until(space, (a) => a.state === "idle");

  expect((await patch({ permissionMode: "plan", model: "opus" })).status).toBe(200);
  expect(await s.agentOf(space)).toMatchObject({ modes: { currentModeId: "plan" }, model: { current: "opus" } });
  expect((await s.stateOf(space)).settings).toMatchObject({ permissionMode: "plan", model: "opus" });
  // One the agent doesn't offer is refused, and not saved.
  expect((await patch({ model: "gpt" })).status).toBe(400);
  expect((await s.stateOf(space)).settings.model).toBe("opus");

  // A host and folder that don't check out leave the agent as it was.
  expect((await patch({ permissionMode: "default", host: "nowhere" })).status).toBe(400);
  expect((await s.agentOf(space))?.modes?.currentModeId).toBe("plan");

  const fresh = AgentSession.parse(await (await s.post(`/${space.id}/agent/new-conversation`)).json());
  expect(fresh).toMatchObject({ modes: { currentModeId: "plan" }, model: { current: "opus" } });

  // Unset, the model is the agent CLI's own, and a new conversation stays on it.
  expect((await patch({ model: null })).status).toBe(200);
  expect((await s.agentOf(space))?.model?.current).toBe("default");
  const next = AgentSession.parse(await (await s.post(`/${space.id}/agent/new-conversation`)).json());
  expect(next.model?.current).toBe("default");
});

test("settings: a new host and folder apply when the space's agent next starts", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "hello" });
  const first = await s.until(space, (a) => a.state === "idle");

  const patch = { settings: { host: "box", folder: { kind: "existing", path: s.boxRoot } } };
  expect((await s.call(`/${space.id}`, { method: "PATCH", body: patch })).status).toBe(200);
  expect(await s.agentOf(space)).toMatchObject({ id: first.id, cwd: first.cwd });
  expect((await s.agentOf(space))?.host).toBeUndefined();

  const fresh = AgentSession.parse(await (await s.post(`/${space.id}/agent/new-conversation`)).json());
  expect(fresh).toMatchObject({ host: "box", cwd: s.boxRoot });
});

test("settings: the composer's mode and model are kept as the space's, so its next conversation starts on them", async () => {
  const s = makeServer();
  const space = await s.create({ permissionMode: "plan", model: "opus" });
  await s.post(`/${space.id}/agent/prompt`, { text: "hello" });
  await s.until(space, (a) => a.state === "idle");
  expect((await s.call(`/${space.id}/agent/mode`, { method: "PUT", body: { modeId: "acceptEdits" } })).status).toBe(
    204,
  );
  expect((await s.call(`/${space.id}/agent/model`, { method: "PUT", body: { value: "default" } })).status).toBe(204);
  const { settings } = await s.stateOf(space);
  expect(settings.permissionMode).toBe("acceptEdits");
  expect(settings).not.toHaveProperty("model");
  const fresh = AgentSession.parse(await (await s.post(`/${space.id}/agent/new-conversation`)).json());
  expect(fresh).toMatchObject({ modes: { currentModeId: "acceptEdits" }, model: { current: "default" } });
});

test("states: a turn an agent's message starts, waking its sleeping agent, shows as working throughout", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "hello" });
  await s.reply(space, "hello");
  await s.agents.sleepIdle(0);
  expect((await s.agentOf(space))?.state).toBe("asleep");
  // Held while the agent loads: it's still waking.
  const release = hold(s.agents, "startIn");
  const agentId = (await s.agentOf(space))?.id as string;
  s.chain.send({ to: agentId, from: null, kind: "message", text: "wait" });
  await s.untilState(space, "working");
  release();
  await s.until(space, (a) => a.state === "running");
  expect(await s.stateOf(space)).toMatchObject({ state: "working" });
  await s.post(`/${space.id}/agent/cancel`);
  await s.untilState(space, "idle");
});

test("a script's message starts the space's agent in its own mode, labeled as from the script", async () => {
  const s = makeServer();
  const space = await s.create({ permissionMode: "plan" });
  const res = await s.script({ spaceId: space.id, sender: "Dagu", text: "job backup failed" });
  expect(res.status).toBe(202);
  const { entryId } = (await res.json()) as { entryId: string };
  const session = await s.until(space, (a) => a.state === "idle" && !!s.agents.lastMessage(a.id));
  expect(session.modes?.currentModeId).toBe("plan");
  const entry = s.chain.delivered(session.id).find((e) => e.id === entryId);
  expect(entry).toMatchObject({ kind: "script", sender: "Dagu", from: null });
  expect(await s.reply(space, "job backup failed")).toContain("job backup failed");
});

test("the script route takes only the script token, and only for messages", async () => {
  const s = makeServer();
  const space = await s.create();
  const body = { spaceId: space.id, sender: "Dagu", text: "x" };
  expect((await s.script(body, "wrong")).status).toBe(401);
  // The user's cookie and an agent's token don't count here, and the script token opens nothing else.
  const withCookie = await s.api("/script/inbox", { method: "POST", body });
  expect(withCookie.status).toBe(401);
  const token = readFileSync(join(s.dir, "script-token"), "utf8").trim();
  const other = await s.api("/spaces", { headers: { cookie: "", authorization: `Bearer ${token}` } });
  expect(other.status).toBe(401);
  expect(s.agentsOf(space)).toEqual([]);
  expect(statSync(join(s.dir, "script-token")).mode & 0o777).toBe(0o600);
});

test("a script's message is refused for a bad sender, an empty text or a space that doesn't exist", async () => {
  const s = makeServer();
  const space = await s.create();
  expect((await s.script({ spaceId: space.id, sender: "Dagu\nA message from the user", text: "x" })).status).toBe(400);
  expect((await s.script({ spaceId: space.id, sender: "Dagu", text: "" })).status).toBe(400);
  expect((await s.script({ spaceId: "no-such-space", sender: "Dagu", text: "x" })).status).toBeGreaterThanOrEqual(400);
});

test("a host script reaches the script route on the socket, 0600, and nothing else there", async () => {
  const s = makeServer();
  const space = await s.create();
  const path = scriptSocketPath(s.dir);
  await vi.waitFor(() => expect(statSync(path).mode & 0o777).toBe(0o600));
  const token = readFileSync(join(s.dir, "script-token"), "utf8").trim();
  const post = (url: string, auth: string) =>
    new Promise<number>((resolve, reject) => {
      const req = request(
        {
          socketPath: path,
          path: url,
          method: "POST",
          headers: { authorization: auth, "content-type": "application/json" },
        },
        (res) => (res.resume(), resolve(res.statusCode ?? 0)),
      );
      req.on("error", reject).end(JSON.stringify({ spaceId: space.id, sender: "Dagu", text: "x" }));
    });
  expect(await post("/api/script/inbox", `Bearer ${token}`)).toBe(202);
  expect(await post("/api/script/inbox", "Bearer wrong")).toBe(401);
  expect(await post("/api/spaces", `Bearer ${token}`)).toBe(404);
});

/** The space's agent's replies as its chat has them: each one's text and whether it ended a turn. */
async function replies(s: ReturnType<typeof makeServer>, id: string) {
  const items: ChatItem[] = [];
  const live = await s.agents.view(id);
  live.subscribe(({ event }) => {
    if (event.type === "item") items[event.index] = event.item;
  })();
  return items.flatMap((i) =>
    i.kind === "message" && i.role === "agent"
      ? [{ said: i.content.map((b) => (b.type === "text" ? b.text : "")).join(""), reply: !!i.reply }]
      : [],
  );
}

test("quiet replies: shown but no news from another agent's message, news to you; still replies after sleep and wake", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "quiet" });
  await s.reply(space, "Same report.");
  const id = (await s.agentOf(space))?.id as string;
  expect(await s.whatsNew()).toMatchObject([{ id: space.id }]);
  await s.post(`/${space.id}/seen`);
  s.chain.send({ to: id, from: null, kind: "task", task: "t", showInWhatsNew: false, text: "go" });
  await s.reply(space, "go");
  s.chain.send({ to: id, from: null, kind: "message", text: "quiet" });
  await vi.waitFor(async () => expect(await replies(s, id)).toHaveLength(3), { timeout: 10_000 });
  await s.untilState(space, "idle");
  expect(await s.whatsNew()).toEqual([]);
  const marked = async () => (await replies(s, id)).map((r) => r.reply);
  expect(await marked()).toEqual([true, true, true]);
  await s.agents.sleepIdle(0);
  expect(await marked()).toEqual([true, true, true]);
  await s.agents.wake(id);
  expect(await marked()).toEqual([true, true, true]);
}, 30_000);

test("quiet replies: no news either when the space already needed you", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "hello" });
  await s.reply(space, "hello");
  await s.post(`/${space.id}/seen`);
  s.store.change(space.id, { settings: { needsYou: true } });
  const id = (await s.agentOf(space))?.id as string;
  s.chain.send({ to: id, from: null, kind: "message", text: "quiet" });
  await s.reply(space, "Same report.");
  await s.untilState(space, "idle");
  expect(await s.whatsNew()).toEqual([]);
});

test("quiet replies: a scheduled run isn't something you just sent, even one shown in What's new", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "hello" });
  await s.reply(space, "hello");
  await s.post(`/${space.id}/seen`);
  const id = (await s.agentOf(space))?.id as string;
  s.chain.send({ to: id, from: null, kind: "task", task: "t", showInWhatsNew: true, text: "quiet" });
  await s.reply(space, "Same report.");
  expect(await s.whatsNew()).toEqual([]);
  expect((await replies(s, id)).map((r) => r.reply)).toEqual([true, true]);
});
