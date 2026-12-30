import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSession, Space, SpaceWithState, Terminal } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import { AgentLogins } from "../agents/logins";
import { AgentManager } from "../agents/manager";
import { Registry } from "../agents/registry";
import { fakeAgentCommand } from "../agents/testing/fake";
import { createApp } from "../app";
import { makeTestAuth, sessionCookie } from "../auth/testing";
import { Chain } from "../chain/chain";
import { InboxStore } from "../chain/inbox";
import { chatOnly } from "../machines/levels";
import { RoleStore } from "../roles/store";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { SpaceAgents } from "./agent";
import { SpaceFolders } from "./folders";
import { SpaceStore } from "./store";
import { SpaceUpdates } from "./updates";

// Task 154's flow through the HTTP API: the agent CLI's login expires, the space shows blocked,
// a login terminal opens, and once it's logged in the failed message and the queued one go.

const auth = await makeTestAuth();
const cookie = await sessionCookie(auth.secret, Date.now() + 600_000);
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

function makeServer() {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-login-flows-"));
  const roles = new RoleStore(join(dir, "claude", "agents"), dir);
  const activity = new ActivityLog(dir);
  const agents = new AgentManager({
    registry: new Registry(dir),
    roles,
    roots: [dir],
    command: fakeAgentCommand(dir),
    record: activity.record,
    history: (id) => activity.events(id),
  });
  stops.push(() => agents.close());
  const inbox = new InboxStore(dir);
  const store = new SpaceStore(dir, () => ({}));
  const folders = new SpaceFolders(store, {
    attachments: "/tmp/meatspace-test-attachments",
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
  const terminals = new FakeTerminalBackend();
  const login = { ready: true };
  const logins = new AgentLogins({
    terminals,
    agents,
    watchMs: 20,
    detect: async () => [{ id: "claude", status: login.ready ? "ready" : "not-logged-in", version: "1.0.0" }],
  });
  const app = createApp({
    auth,
    agents,
    roles,
    inbox,
    activity,
    chain,
    spaces: { store, folders },
    spaceAgents,
    terminals,
    logins,
  });
  const api = (path: string, body?: unknown) =>
    app.request(`/api${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { dir, agents, activity, terminals, login, api };
}

test("an expired login blocks the space with its message kept; after the login terminal, it and the queued one are sent", async () => {
  const s = makeServer();
  const space = Space.parse(await (await s.api("/spaces", { name: "Builder" })).json());
  const state = async () => SpaceWithState.parse(await (await s.api(`/spaces/${space.id}`)).json());
  const replies = async () => {
    const agent = AgentSession.parse(await (await s.api(`/spaces/${space.id}/agent`)).json());
    return s.agents.lastMessage(agent.id) ?? "";
  };
  const until = <T>(f: () => Promise<T>) => vi.waitFor(f, { timeout: 10_000, interval: 20 });

  expect((await s.api(`/spaces/${space.id}/agent/prompt`, { text: "hello" })).status).toBe(202);
  await until(async () => expect(await replies()).toContain("hello"));
  await until(async () => expect((await state()).state).toBe("idle"));

  const loggedOut = join(s.dir, "logged-out");
  writeFileSync(loggedOut, "");
  s.login.ready = false;
  expect((await s.api(`/spaces/${space.id}/agent/prompt`, { text: "first" })).status).toBe(202);
  await until(async () => expect(await state()).toMatchObject({ state: "blocked", loginRequired: true }));
  const queued = await s.api(`/spaces/${space.id}/agent/prompt`, { text: "second" });
  expect(queued.status).toBe(202);
  expect(await queued.json()).toMatchObject({ text: "second" });

  const opened = await s.api("/agent-clis/claude/login", { spaceId: space.id });
  expect(opened.status).toBe(201);
  const terminal = Terminal.parse(await opened.json());
  expect(terminal.spaceId).toBe(space.id);
  expect(s.terminals.remoteArgv.get(terminal.id)?.slice(-3)).toEqual(["claude", "auth", "login"]);

  // The login finishes: the terminal ends, and the CLI is logged in again.
  rmSync(loggedOut);
  s.login.ready = true;
  await s.terminals.kill(terminal.id);
  await until(async () => expect(await replies()).toContain("second"));
  const agent = AgentSession.parse(await (await s.api(`/spaces/${space.id}/agent`)).json());
  expect(agent.loginRequired).toBeUndefined();
  // "first" ran again, without showing twice as sent, and before "second".
  await until(async () => {
    const events = s.activity.events(agent.id);
    const prompts = events.flatMap((e) => (e.type === "prompt" ? [e.text] : []));
    expect(prompts.filter((t) => t === "first")).toHaveLength(1);
    const said = events.flatMap((e) => (e.type === "message" && e.role === "agent" ? [e.text] : []));
    expect(said.findIndex((t) => t.includes("first"))).toBeLessThan(said.findIndex((t) => t.includes("second")));
    expect(said.findIndex((t) => t.includes("first"))).toBeGreaterThan(-1);
  });
  expect((await state()).loginRequired).toBeUndefined();
});

test("a login is refused for an unknown agent CLI or space", async () => {
  const s = makeServer();
  expect((await s.api("/agent-clis/nope/login", { spaceId: "home" })).status).toBe(404);
  expect((await s.api("/agent-clis/claude/login", { spaceId: "s-nope" })).status).toBe(404);
});

test("an agent asleep when its login expired is blocked when woken; after a login, the message is sent", async () => {
  const s = makeServer();
  const space = Space.parse(await (await s.api("/spaces", { name: "Builder" })).json());
  const state = async () => SpaceWithState.parse(await (await s.api(`/spaces/${space.id}`)).json());
  const until = <T>(f: () => Promise<T>) => vi.waitFor(f, { timeout: 10_000, interval: 20 });
  await s.api(`/spaces/${space.id}/agent/prompt`, { text: "hello" });
  await until(async () => expect((await state()).state).toBe("idle"));
  const { agentId } = await state();
  await until(async () => expect(s.agents.lastMessage(agentId as string)).toContain("hello"));
  await s.agents.sleepIdle(0);

  const loggedOut = join(s.dir, "logged-out");
  writeFileSync(loggedOut, "");
  s.login.ready = false;
  expect((await s.api(`/spaces/${space.id}/agent/prompt`, { text: "later" })).status).toBe(202);
  await until(async () => expect(await state()).toMatchObject({ state: "blocked", loginRequired: true }));

  rmSync(loggedOut);
  s.login.ready = true;
  expect((await s.api("/agent-clis")).status).toBe(200);
  await until(async () => expect(s.agents.lastMessage(agentId as string)).toContain("later"));
  expect((await state()).loginRequired).toBeUndefined();
});

test("a login the agent still refuses keeps the space blocked with its message, until a real one", async () => {
  const s = makeServer();
  const space = Space.parse(await (await s.api("/spaces", { name: "Builder" })).json());
  const state = async () => SpaceWithState.parse(await (await s.api(`/spaces/${space.id}`)).json());
  const until = <T>(f: () => Promise<T>) => vi.waitFor(f, { timeout: 10_000, interval: 20 });
  await s.api(`/spaces/${space.id}/agent/prompt`, { text: "hello" });
  await until(async () => expect((await state()).state).toBe("idle"));
  const { agentId } = await state();
  await until(async () => expect(s.agents.lastMessage(agentId as string)).toContain("hello"));

  const loggedOut = join(s.dir, "logged-out");
  writeFileSync(loggedOut, "");
  s.login.ready = false;
  await s.api(`/spaces/${space.id}/agent/prompt`, { text: "kept" });
  await until(async () => expect(await state()).toMatchObject({ state: "blocked", loginRequired: true }));

  // Detection says ready, but the agent still refuses: the turn waits again.
  s.login.ready = true;
  await s.api("/agent-clis");
  await until(async () => expect(await state()).toMatchObject({ state: "blocked", loginRequired: true }));
  rmSync(loggedOut);
  await s.api("/agent-clis");
  await until(async () => expect(s.agents.lastMessage(agentId as string)).toContain("kept"));
});

test("a space's first message while logged out blocks it with the message kept, and it's sent after the login", async () => {
  const s = makeServer();
  const space = Space.parse(await (await s.api("/spaces", { name: "Builder" })).json());
  const state = async () => SpaceWithState.parse(await (await s.api(`/spaces/${space.id}`)).json());
  const until = <T>(f: () => Promise<T>) => vi.waitFor(f, { timeout: 10_000, interval: 20 });
  const loggedOut = join(s.dir, "logged-out");
  writeFileSync(loggedOut, "");
  s.login.ready = false;

  const first = await s.api(`/spaces/${space.id}/agent/prompt`, { text: "first" });
  expect(first.status).toBe(202);
  expect(await first.json()).toMatchObject({ text: "first" });
  expect(await state()).toMatchObject({ state: "blocked", loginRequired: true });
  expect((await s.api(`/spaces/${space.id}/agent/prompt`, { text: "second" })).status).toBe(202);
  const before = (await state()).agentId;

  // Detection says ready, but the agent still refuses: it goes on waiting, as the same session.
  const failed = vi.spyOn(console, "error").mockImplementation(() => undefined);
  s.login.ready = true;
  await s.api("/agent-clis");
  // Sent while the refused start is still under way: it waits too.
  expect((await s.api(`/spaces/${space.id}/agent/prompt`, { text: "third" })).status).toBe(202);
  await until(async () => expect(failed).toHaveBeenCalled());
  failed.mockRestore();
  expect(await state()).toMatchObject({ state: "blocked", loginRequired: true, agentId: before });

  rmSync(loggedOut);
  await s.api("/agent-clis");
  await until(async () => expect(s.agents.lastMessage((await state()).agentId as string)).toContain("third"));
  const { agentId, loginRequired } = await state();
  expect(loginRequired).toBeUndefined();
  const said = s.activity
    .events(agentId as string)
    .flatMap((e) => (e.type === "message" && e.role === "agent" ? [e.text] : []));
  const order = ["first", "second", "third"].map((word) => said.findIndex((t) => t.includes(word)));
  expect(order[0]).toBeGreaterThan(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
}, 20_000);
