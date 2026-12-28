import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentSession,
  Attachment,
  type DeliveredEntry,
  InboxEntry,
  InboxEntryList,
  SessionEvent,
  Space,
  type SpaceInboxEntry,
  SpaceTree,
} from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { afterEach, expect, test, vi } from "vitest";
import { claudeCli } from "../agents/cli/claude";
import { CONTEXT_MARK } from "../agents/cli/cli";
import { fakeAgentCommand, makeTestAgents } from "../agents/testing/fake";
import { createApp } from "../app";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { Chain } from "../chain/chain";
import { chatOnly } from "../machines/levels";
import type { TerminalBackend } from "../terminals/backend";
import { HerdrCoreBackend } from "../terminals/herdr-core/backend";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { SpaceAgents } from "./agent";
import { SpaceFolders } from "./folders";
import { SpaceStore } from "./store";
import { SpaceUpdates } from "./updates";

// Each space's one agent, through the HTTP API with the fake ACP agent (see agents/testing/fake-agent.ts).

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);

const stops: (() => unknown)[] = [];
const tmpDir = () => mkdtempSync(join(tmpdir(), "meatspace-delete-"));
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

function makeServer(terminals: TerminalBackend = new FakeTerminalBackend()) {
  // A second CLI without hooks, spoken to as the fake agent speaks.
  const test = makeTestAgents((dir) => ({
    cli: { ...claudeCli, id: "codex", needsContext: true },
    command: fakeAgentCommand(dir),
  }));
  const { agents, inbox, activity, dir } = test;
  stops.push(() => agents.close());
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
    summary: () => "Built the thing.",
  });
  const app = createApp({
    auth,
    ...test,
    chain,
    spaces: { store, folders },
    spaceAgents,
    terminals,
  });
  const call = (path: string, init: Omit<RequestInit, "body"> & { body?: unknown } = {}) =>
    app.request(`/api/spaces${path}`, {
      ...init,
      headers: { cookie, "content-type": "application/json", ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const post = (path: string, body: unknown = {}) => call(path, { method: "POST", body });
  // Sibling names are unique.
  let made = 0;
  const create = async (settings: Space["settings"] = {}) => {
    const res = await post("", { name: made++ ? `Builder ${made}` : "Builder", settings });
    return Space.parse(await res.json());
  };
  const agentOf = async (space: Space) => {
    const body = await (await call(`/${space.id}/agent`)).json();
    return body === null ? null : AgentSession.parse(body);
  };
  /** Waits for the space's agent to have `state`, and returns it. */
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
  return { ...test, spaceAgents, app, store, chain, call, post, create, agentOf, until, reply };
}

test("prompting a space with no agent starts it with the space's folder, role, mode and model", async () => {
  const s = makeServer();
  s.roles.create({ id: "builder", name: "Builder", description: "Builds", prompt: "You build." });
  const space = await s.create({ role: "builder", permissionMode: "default", model: "haiku" });
  expect(await s.agentOf(space)).toBeNull();
  expect((await s.call(`/${space.id}/agent/events`)).status).toBe(404);

  expect((await s.post(`/${space.id}/agent/prompt`, { text: "role" })).status).toBe(202);
  const session = await s.until(space, (a) => a.state === "idle");
  // Its Auto folder is made as it starts.
  const folder = s.store.get(space.id).settings.folder?.path;
  expect(folder).toMatch(/\/spaces\/builder-[0-9a-f]{4}$/);
  expect(session).toMatchObject({ spaceId: space.id, cwd: folder, role: { id: "builder" } });
  expect(session.modes?.currentModeId).toBe("default");
  expect(session.model?.current).toBe("haiku");
  const setup = JSON.parse(await s.reply(space, "builder"));
  expect(setup.meta.claudeCode.options.agent).toBe("builder");
  expect((await s.call(`/${space.id}/agent/events`)).status).toBe(200);
});

test("a preamble goes on top of the first prompt that starts the agent, once", async () => {
  const s = makeServer();
  const space = await s.create({ preamble: "Context: queued work." });
  expect(s.store.get(space.id).settings.preamble).toBe("Context: queued work.");
  await s.post(`/${space.id}/agent/prompt`, { text: "first" });
  await s.until(space, (a) => a.state === "idle");
  expect(s.store.get(space.id).settings.preamble).toBeUndefined();
  expect(await s.reply(space, "first")).toContain("Context: queued work.");
  await s.post(`/${space.id}/agent/prompt`, { text: "second" });
  await s.until(space, (a) => a.state === "idle");
  expect(await s.reply(space, "second")).not.toContain("Context: queued work.");
});

test("a space has one agent: prompts at once start one", async () => {
  const s = makeServer();
  const space = await s.create();
  const [first, second] = await Promise.all([
    s.post(`/${space.id}/agent/prompt`, { text: "one" }),
    s.post(`/${space.id}/agent/prompt`, { text: "two" }),
  ]);
  expect([first?.status, second?.status]).toEqual([202, 202]);
  // Whichever reached the agent second waited in its queue: the two race.
  const bodies = (await Promise.all([first?.text(), second?.text()])).filter(Boolean) as string[];
  expect(bodies.map((b) => InboxEntry.parse(JSON.parse(b)))).toMatchObject([{ kind: "user" }]);
  expect(s.agents.list().filter((a) => a.spaceId === space.id)).toHaveLength(1);
  await s.until(space, (a) => a.state === "idle");
  expect(s.agents.list().filter((a) => a.spaceId === space.id)).toHaveLength(1);
});

test("a message sent while the agent works is queued, and goes next once the turn ends", async () => {
  const s = makeServer();
  const space = await s.create();
  expect((await s.post(`/${space.id}/agent/prompt`, { text: "wait" }))?.status).toBe(202);
  await s.until(space, (a) => a.state === "running");
  const queued = await s.post(`/${space.id}/agent/prompt`, { text: "hello" });
  expect(InboxEntry.parse(await queued?.json())).toMatchObject({ kind: "user" });

  // Cancelling ends the waiting turn, and the queued message goes next.
  expect((await s.post(`/${space.id}/agent/cancel`)).status).toBe(204);
  expect(await s.reply(space, "hello")).toContain("hello");
  expect(s.agents.list().filter((a) => a.spaceId === space.id)).toHaveLength(1);
});

/**
 * Reads a space's agent's stream for its queue and delivered events: `until` reads until the queue
 * matches, `delivered` until what was delivered does.
 */
async function watchQueue(res: Response) {
  const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error("no body");
  const seen: { queue?: SpaceInboxEntry[]; delivered?: DeliveredEntry[] } = {};
  let buffer = "";
  const read = async <T extends "queue" | "delivered">(
    type: T,
    done: (q: NonNullable<(typeof seen)[T]>) => boolean,
  ) => {
    for (let q = seen[type]; !q || !done(q as NonNullable<(typeof seen)[T]>); q = seen[type]) {
      const { value, done: ended } = await reader.read();
      if (ended) throw new Error("stream ended");
      buffer += value;
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const data = block.split("\n").find((l) => l.startsWith("data:"));
        const event = data && SessionEvent.parse(JSON.parse(data.slice(5)));
        if (event && event.type === "queue") seen.queue = event.entries;
        if (event && event.type === "delivered") seen.delivered = event.entries;
      }
    }
    return seen[type] as NonNullable<(typeof seen)[T]>;
  };
  return {
    until: (done: (q: SpaceInboxEntry[]) => boolean) => read("queue", done),
    delivered: (done: (d: DeliveredEntry[]) => boolean) => read("delivered", done),
    close: () => reader.cancel(),
  };
}

test("what waits for a space's agent streams with its chat, and can be edited or cancelled until it's delivered", async () => {
  const s = makeServer();
  const space = await s.create();
  const child = Space.parse(await (await s.post("", { name: "Child", parentId: space.id })).json());
  await s.post(`/${space.id}/agent/prompt`, { text: "wait" });
  await s.post(`/${child.id}/agent/prompt`, { text: "hi" });
  const { id } = await s.until(space, (a) => a.state === "running");
  const childAgent = await s.until(child, (a) => a.state === "idle");

  const queue = await watchQueue(await s.call(`/${space.id}/agent/events`));
  stops.push(queue.close);
  expect(await queue.until(() => true)).toEqual([]);
  const first = InboxEntry.parse(await (await s.post(`/${space.id}/agent/prompt`, { text: "first" })).json());
  const second = InboxEntry.parse(await (await s.post(`/${space.id}/agent/prompt`, { text: "second" })).json());
  s.chain.send({ to: id, from: childAgent.id, kind: "report", text: "tests pass" });
  expect(await queue.until((q) => q.length === 3)).toEqual([
    { id: first.id, kind: "user", text: "first" },
    { id: second.id, kind: "user", text: "second" },
    { id: expect.any(String), kind: "report", text: "tests pass", fromSpace: child.id },
  ]);

  const patch = (entry: string, text: string) =>
    s.call(`/${space.id}/agent/queue/${entry}`, { method: "PATCH", body: { text } });
  const cancel = (entry: string) => s.call(`/${space.id}/agent/queue/${entry}`, { method: "DELETE" });
  expect((await patch(first.id, "first, edited")).status).toBe(204);
  expect((await cancel(second.id)).status).toBe(204);
  expect((await queue.until((q) => q.length === 2)).map((e) => e.text)).toEqual(["first, edited", "tests pass"]);
  expect((await patch(first.id, " ")).status).toBe(400);
  expect((await cancel(second.id)).status).toBe(404);
  expect((await patch("nope", "x")).status).toBe(404);

  // The turn ends: the edited message goes, the cancelled one never does, and nothing delivered can be changed.
  await s.post(`/${space.id}/agent/cancel`);
  expect(await queue.until((q) => q.length === 0)).toEqual([]);
  expect(s.inbox.of(id).map((e) => e.text)).toEqual(["first, edited", "tests pass"]);
  expect((await patch(first.id, "too late")).status).toBe(404);

  // Who what was delivered from others is from streams too, for the chat to show: the child, or the task by its name.
  s.chain.send({ to: id, from: null, kind: "task", task: "t1", taskName: "Nightly", text: "check the build" });
  expect(await queue.delivered((d) => d.length === 2)).toEqual([
    { id: expect.any(String), kind: "report", fromSpace: child.id },
    { id: expect.any(String), kind: "task", taskName: "Nightly" },
  ]);
});

test("a message wakes a sleeping agent, and restart brings a crashed one back", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "first" });
  const { id } = await s.until(space, (a) => a.state === "idle");
  await s.agents.sleepNow(id);
  expect((await s.agentOf(space))?.state).toBe("asleep");
  await s.post(`/${space.id}/agent/prompt`, { text: "again" });
  expect(await s.reply(space, "again")).toContain("again");

  await s.post(`/${space.id}/agent/prompt`, { text: "crash" });
  await s.until(space, (a) => a.state === "dead");
  const restarted = await s.post(`/${space.id}/agent/restart`);
  expect(restarted.status).toBe(200);
  expect(AgentSession.parse(await restarted.json())).toMatchObject({ id, state: "idle" });
});

test("restarting an agent that has no transcript to load starts a new conversation that takes over its inbox", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "first" });
  const { id } = await s.until(space, (a) => a.state === "idle");
  await s.agents.sleepNow(id);
  rmSync(join(s.dir, `${id}.json`));
  const res = await s.post(`/${space.id}/agent/restart`);
  expect(res.status).toBe(200);
  const fresh = AgentSession.parse(await res.json());
  expect(fresh.id).not.toBe(id);
  expect(s.agents.get(id)).toBeUndefined();
  await s.post(`/${space.id}/agent/prompt`, { text: "after" });
  expect(await s.reply(space, "after")).toContain("after");
});

test("a message to an agent whose transcript was never written starts a new conversation by itself and is delivered there", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "first" });
  const { id } = await s.until(space, (a) => a.state === "idle");
  await s.agents.sleepNow(id);
  rmSync(join(s.dir, `${id}.json`));
  await s.post(`/${space.id}/agent/prompt`, { text: "after" });
  const fresh = await s.until(space, (a) => a.id !== id && a.state === "idle");
  expect(s.agents.get(id)).toBeUndefined();
  expect(fresh.state).toBe("idle");
  expect(await s.reply(space, "after")).toContain("after");
});

test("a new conversation: a fresh agent takes over the queue, with nothing of the old conversation and no report to the parent", async () => {
  const s = makeServer();
  const parent = await s.create();
  await s.post(`/${parent.id}/agent/prompt`, { text: "lead" });
  const lead = await s.until(parent, (a) => a.state === "idle");
  const space = Space.parse(await (await s.post("", { name: "Child", parentId: parent.id })).json());
  await s.post(`/${space.id}/agent/prompt`, { text: "wait" });
  const old = await s.until(space, (a) => a.state === "running");
  expect((await s.post(`/${space.id}/agent/prompt`, { text: "queued" })).status).toBe(202);

  const res = await s.post(`/${space.id}/agent/new-conversation`);
  expect(res.status).toBe(200);
  const fresh = AgentSession.parse(await res.json());
  expect(fresh.id).not.toBe(old.id);
  expect(s.agents.get(old.id)).toBeUndefined();
  // The queued message goes to the new agent, which never saw "wait".
  expect(await s.reply(space, "queued")).not.toContain("wait");
  expect((await s.agentOf(space))?.id).toBe(fresh.id);
  expect(s.inbox.of(lead.id).filter((e) => e.kind === "auto_report")).toEqual([]);

  expect((await s.post("/nope/agent/new-conversation")).status).toBe(404);
});

test("attachments are saved in Meatspace's own folder, not the space's, under a free name, and the agent reads and the API serves them", async () => {
  const s = makeServer();
  const space = await s.create();
  const attach = async (name: string, text: string) => {
    const res = await s.post(`/${space.id}/attachments`, { name, data: Buffer.from(text).toString("base64") });
    expect(res.status).toBe(201);
    return Attachment.parse(await res.json()).path;
  };
  const first = await attach("notes.txt", "first notes");
  const dir = join(s.dir, "attachments", space.id);
  expect(first).toBe(`${dir}/notes.txt`);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  // A taken name gets a counter; folders, link syntax and a leading dot go.
  expect(await attach("notes.txt", "second notes")).toBe(`${dir}/notes-2.txt`);
  expect(await attach("../a/[x]<y>.md", "x")).toBe(`${dir}/-x-y-.md`);
  expect(await attach(".env", "x")).toBe(`${dir}/env`);
  expect(readFileSync(first, "utf8")).toBe("first notes");

  await s.post(`/${space.id}/agent/prompt`, { text: `cat ${first}` });
  expect(await s.reply(space, "first notes")).toBe("first notes");

  const served = await s.call(`/${space.id}/attachment/notes.txt`);
  expect(served.status).toBe(200);
  expect(await served.text()).toBe("first notes");
  expect((await s.call(`/${space.id}/attachment/nope.png`)).status).toBe(404);

  expect((await s.post(`/${space.id}/attachments`, { name: "x", data: "not base64!" })).status).toBe(400);
  expect((await s.post("/nope/attachments", { name: "x", data: "" })).status).toBe(404);
}, 30_000);

test("an attachments folder that's a symlink is refused, so nothing is written through it", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/attachments`, { name: "a", data: "" });
  const dir = join(s.dir, "attachments", space.id);
  const elsewhere = mkdtempSync(join(tmpdir(), "meatspace-elsewhere-"));
  rmSync(dir, { recursive: true });
  symlinkSync(elsewhere, dir);
  expect((await s.post(`/${space.id}/attachments`, { name: "b", data: "" })).status).toBe(400);
  expect(readdirSync(elsewhere)).toEqual([]);
}, 30_000);

test("the agent's mode and model are switched on the space", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "hi" });
  await s.until(space, (a) => a.state === "idle");
  const put = (what: string, body: unknown) => s.call(`/${space.id}/agent/${what}`, { method: "PUT", body });
  expect((await put("mode", { modeId: "plan" })).status).toBe(204);
  expect((await put("model", { value: "opus" })).status).toBe(204);
  expect(await s.agentOf(space)).toMatchObject({ modes: { currentModeId: "plan" }, model: { current: "opus" } });
  expect((await put("mode", { modeId: "nope" })).status).toBe(400);
  expect((await put("model", { value: "nope" })).status).toBe(400);
});

test("permission requests are answered on the space", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "tool" });
  const { waiting } = await s.until(space, (a) => a.waiting !== undefined);
  if (waiting?.request.kind !== "permission") throw new Error("no permission request");
  const answer = await s.post(`/${space.id}/agent/permissions/${waiting.request.requestId}`, { optionId: "allow" });
  expect(answer.status).toBe(204);
  expect(await s.reply(space, "permission: allow")).toBe("permission: allow");
});

test("deleting a space stops its agent and its subspaces', even with herdr-core unreachable", async () => {
  const s = makeServer(new HerdrCoreBackend(join(tmpDir(), "no-herdr-core.sock")));
  const top = await s.create();
  const sub = Space.parse(await (await s.post("", { name: "Sub", parentId: top.id })).json());
  const other = await s.create();
  for (const space of [top, sub, other]) await s.post(`/${space.id}/agent/prompt`, { text: "hi" });
  const [topAgent, subAgent, otherAgent] = (
    await Promise.all([top, sub, other].map((space) => s.until(space, (a) => a.state === "idle")))
  ).map((a) => a.id);
  // One is mid-turn when its space goes.
  await s.post(`/${sub.id}/agent/prompt`, { text: "wait" });
  await s.until(sub, (a) => a.state === "running");

  expect((await s.call(`/${top.id}`, { method: "DELETE" })).status).toBe(204);
  const listed = s.agents.list().map((a) => a.id);
  expect(listed).not.toContain(topAgent);
  expect(listed).not.toContain(subAgent);
  expect(listed).toContain(otherAgent);
});

test("deleting a space whose agent is still starting stops it once it has started", async () => {
  const s = makeServer();
  const space = await s.create();
  const prompted = s.post(`/${space.id}/agent/prompt`, { text: "hi" });
  expect((await s.call(`/${space.id}`, { method: "DELETE" })).status).toBe(204);
  await prompted;
  expect(s.agents.list().filter((a) => a.spaceId === space.id)).toEqual([]);
});

test("switching a space to another agent CLI starts a new conversation that opens with the space's summary", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "hi" });
  await vi.waitFor(() => expect(s.spaceAgents.stateOf(space.id).state).toBe("idle"));
  const before = s.spaceAgents.mustOf(space.id);
  const patch = await s.call(`/${space.id}`, { method: "PATCH", body: { settings: { agentCli: "codex" } } });
  expect(patch.status).toBe(200);
  const after = s.spaceAgents.mustOf(space.id);
  expect(after.id).not.toBe(before.id);
  expect(after).toMatchObject({ cli: "codex", handover: expect.stringContaining("Built the thing.") });

  await s.post(`/${space.id}/agent/prompt`, { text: "carry on" });
  await vi.waitFor(() => expect(s.spaceAgents.stateOf(space.id).state).toBe("idle"));
  expect(s.agents.lastMessage(after.id)).toContain("Built the thing.");
  expect(s.spaceAgents.mustOf(space.id).handover).toBeUndefined();
});

test("a switch of agent CLI can leave the summary out, for an agent that isn't given other machines' words", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "hi" });
  await vi.waitFor(() => expect(s.spaceAgents.stateOf(space.id).state).toBe("idle"));
  await s.spaceAgents.useSettings(space.id, { agentCli: "codex" }, { bare: true });
  const { handover } = s.spaceAgents.mustOf(space.id);
  expect(handover).toContain("was switched");
  expect(handover).not.toContain("Built the thing.");
});

test("errors: no such space, no agent yet, an agent CLI Meatspace doesn't run", async () => {
  const s = makeServer();
  expect((await s.post("/nope/agent/prompt", { text: "hi" })).status).toBe(404);
  const space = await s.create({ agentCli: "gemini" });
  expect((await s.post(`/${space.id}/agent/cancel`)).status).toBe(404);
  expect((await s.post(`/${space.id}/agent/restart`)).status).toBe(404);
  const refused = await s.post(`/${space.id}/agent/prompt`, { text: "hi" });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({ error: "agent CLI gemini isn't supported" });
  expect((await s.post(`/${space.id}/agent/prompt`, {})).status).toBe(400);
});

test("the Debug Spaces view's flow: the tree from Home, and each space's agent with its inbox", async () => {
  const s = makeServer();
  const parent = await s.create();
  const child = Space.parse(await (await s.post("", { name: "Child", parentId: parent.id })).json());
  const tree = SpaceTree.parse(await (await s.call("")).json());
  expect(tree).toMatchObject({
    id: "home",
    state: "idle",
    children: [{ id: parent.id, state: "idle", children: [{ id: child.id, state: "idle", children: [] }] }],
  });
  for (const id of ["home", parent.id, child.id]) expect(await (await s.call(`/${id}/agent`)).json()).toBeNull();
  expect((await s.call("/nope/agent")).status).toBe(404);

  // Prompting the child starts its agent; a second prompt waits in the agent's inbox until the turn ends.
  await s.post(`/${child.id}/agent/prompt`, { text: "wait" });
  const running = await s.until(child, (a) => a.state === "running");
  expect(SpaceTree.parse(await (await s.call("")).json()).children[0]?.children[0]?.state).toBe("working");
  await s.post(`/${child.id}/agent/prompt`, { text: "next" });
  const inbox = async () =>
    InboxEntryList.parse(
      await (await s.app.request(`/api/agents/sessions/${running.id}/inbox`, { headers: { cookie } })).json(),
    );
  expect(await inbox()).toMatchObject([{ kind: "user", text: "next" }]);
  expect((await inbox())[0]?.deliveredAt).toBeUndefined();
  await s.post(`/${child.id}/agent/cancel`);
  expect(await s.reply(child, "next")).toContain("next");
  expect((await inbox())[0]?.deliveredAt).toBeDefined();

  // Only the prompted space has an agent; deleting the space takes its agent route with it.
  expect(await s.agentOf(parent)).toBeNull();
  expect((await s.agentOf(child))?.spaceId).toBe(child.id);
  expect((await s.call(`/${parent.id}`, { method: "DELETE" })).status).toBe(204);
  expect((await s.call(`/${child.id}/agent`)).status).toBe(404);
});

test("a message said in conversation mode tells the agent so, also after waiting its turn (task 456)", async () => {
  const s = makeServer();
  const space = await s.create();
  await s.post(`/${space.id}/agent/prompt`, { text: "typed" });
  await s.until(space, (a) => a.state === "idle");
  expect(await s.reply(space, "typed")).not.toContain("conversation mode");
  await s.post(`/${space.id}/agent/prompt`, { text: "wait" });
  await s.post(`/${space.id}/agent/prompt`, { text: "spoken", conversation: true });
  await s.post(`/${space.id}/agent/cancel`, {});
  await s.until(space, (a) => a.state === "idle");
  expect(await s.reply(space, "spoken")).toContain("conversation mode");
});

test("a replayed context block isn't shown in a Claude chat (task 456)", () => {
  const chunk = (text: string) => ({
    sessionId: "s",
    update: { sessionUpdate: "user_message_chunk" as const, content: { type: "text" as const, text } },
  });
  expect(claudeCli.update(chunk(`${CONTEXT_MARK}note`))).toBeUndefined();
  expect(claudeCli.update(chunk("hello"))).toBeDefined();
});
