import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSession, HostList } from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { afterEach, expect, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import { createApp } from "../app";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { Chain } from "../chain/chain";
import { InboxStore } from "../chain/inbox";
import { chatOnly } from "../machines/levels";
import { RoleStore } from "../roles/store";
import { loadSettings } from "../settings";
import { SpaceStore } from "../spaces/store";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { remoteHost, resolveRemoteFolder } from "./hosts";
import { AgentManager } from "./manager";
import { FolderError, Registry } from "./registry";
import { fakeAgentCommand } from "./testing/fake";

// A "remote" host is the fake agent started by a wrapper command, with transcripts of its own and
// folders that don't exist here, as on another machine.

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);
const MINUTE = 60_000;
// These tests start and kill real processes, which can take seconds when the machine is busy.
vi.setConfig({ testTimeout: 60_000 });
const waitFor = <T>(check: () => T) => vi.waitFor(check, { timeout: 15_000 });
const running: AgentManager[] = [];
afterEach(async () => {
  for (const agents of running.splice(0)) await agents.close();
});

const tmp = () => mkdtempSync(join(tmpdir(), "meatspace-hosts-"));

function makeDirs() {
  const dirs = { config: tmp(), local: tmp(), projects: tmp(), remote: tmp(), online: "" };
  // The remote host is reachable while this file exists.
  dirs.online = join(dirs.remote, "online");
  writeFileSync(dirs.online, "");
  return dirs;
}

function makeServer(dirs: ReturnType<typeof makeDirs>, now?: () => number) {
  const fake = fakeAgentCommand(dirs.remote);
  const roles = new RoleStore(join(dirs.config, "claude", "agents"), dirs.config);
  const activity = new ActivityLog(dirs.config);
  const agents = new AgentManager({
    registry: new Registry(dirs.config),
    roles,
    roots: [dirs.projects],
    command: fakeAgentCommand(dirs.local),
    hosts: {
      box: remoteHost({
        level: "chat-only",
        command: [
          "sh",
          "-c",
          'test -e "$0" || { echo "ssh: connect to host box: No route to host" >&2; exit 255; }; exec "$@"',
          dirs.online,
          fake.command,
          ...fake.args,
        ],
        roots: ["/srv/work"],
        sleepAfterMinutes: 5,
      }),
    },
    record: activity.record,
    now,
  });
  running.push(agents);
  const inbox = new InboxStore(dirs.config);
  const spaces = new SpaceStore(dirs.config, () => ({}));
  const chain = new Chain({ spaces, agents, inbox, record: activity.record, levels: chatOnly() });
  const app = createApp({
    auth,
    agents,
    roles,
    inbox,
    chain,
    activity,
    terminals: new FakeTerminalBackend(),
  });
  const call = (path: string, init: RequestInit = {}) =>
    app.request(`/api/agents${path}`, { ...init, headers: { cookie, ...init.headers } });
  const post = (path: string, body?: unknown) =>
    call(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  /** Prompts and waits for the echo. */
  const chat = async (id: string, text: string) => {
    expect((await post(`/sessions/${id}/prompt`, { text })).status).toBe(202);
    await waitFor(() => {
      expect(agents.get(id)?.state).toBe("idle");
      expect(agents.lastMessage(id)).toBe(`echo: ${text}`);
    });
  };
  const state = (id: string) => agents.get(id)?.state;
  return { agents, chain, inbox, activity, call, post, chat, state };
}

test("remote folders: absolute, normalized, at or under a root", () => {
  expect(resolveRemoteFolder("/srv/work", ["/srv/work"])).toBe("/srv/work");
  expect(resolveRemoteFolder("/srv/work/a/./b/", ["/srv/work/"])).toBe("/srv/work/a/b");
  for (const bad of ["/srv/work/../etc", "/srv/workshop", "/etc", "srv/work", "../srv/work"])
    expect(() => resolveRemoteFolder(bad, ["/srv/work"])).toThrow(FolderError);
});

test("settings: hosts are optional, and `local` is reserved", () => {
  const dir = tmp();
  expect(loadSettings(dir).hosts).toEqual({});
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ hosts: { local: { command: ["x"], roots: ["/a"] } } }));
  expect(() => loadSettings(dir)).toThrow(/this machine/);
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ hosts: { box: { command: ["x"], roots: ["rel"] } } }));
  expect(() => loadSettings(dir)).toThrow(/absolute/);
});

test("agents on a remote host: start, chat, a dropped connection, unreachable and back, sleep, wake, resume", async () => {
  const dirs = makeDirs();
  let now = 0;
  const server = makeServer(dirs, () => now);
  expect(HostList.parse(await (await server.call("/hosts")).json())).toEqual(["local", "box"]);

  // A folder outside the host's roots, or a host that isn't configured, is refused.
  expect((await server.post("/sessions", { cwd: "/srv/other", host: "box" })).status).toBe(400);
  expect((await server.post("/sessions", { cwd: dirs.projects, host: "box" })).status).toBe(400);
  expect((await server.post("/sessions", { cwd: "/srv/work", host: "nope" })).status).toBe(404);

  const res = await server.post("/sessions", { cwd: "/srv/work/repo/../app", host: "box" });
  expect(res.status).toBe(201);
  const remote = AgentSession.parse(await res.json());
  expect(remote).toMatchObject({ host: "box", cwd: "/srv/work/app", title: "app" });
  const localDir = join(dirs.projects, "p");
  mkdirSync(localDir);
  const local = AgentSession.parse(await (await server.post("/sessions", { cwd: localDir })).json());
  expect(local.host).toBeUndefined();
  await server.chat(remote.id, "hello");
  await server.chat(local.id, "hi");

  // One process per host: the remote session isn't open in the local one.
  await server.post(`/sessions/${local.id}/prompt`, { text: "open" });
  await waitFor(() => expect(server.agents.lastMessage(local.id)).toMatch(/^\[/));
  expect(JSON.parse(server.agents.lastMessage(local.id) ?? "")).toEqual([local.id]);
  await waitFor(() => expect(server.state(local.id)).toBe("idle"));

  // The connection drops (here, the remote process dies): only that host's sessions are dead.
  await server.post(`/sessions/${remote.id}/prompt`, { text: "crash" });
  await waitFor(() => expect(server.state(remote.id)).toBe("dead"));
  expect(server.state(local.id)).toBe("idle");
  await server.chat(local.id, "still here");

  // While the host is unreachable, its sessions say so, and can't be started there.
  rmSync(dirs.online);
  expect((await server.post(`/sessions/${remote.id}/wake`)).status).toBe(502);
  const failed = await server.post("/sessions", { cwd: "/srv/work", host: "box" });
  expect(failed.status).toBe(502);
  expect(((await failed.json()) as { error: string }).error).toMatch(/couldn't start the agent on host box/);
  // Admin shows each host's folders, and why it last failed to start.
  const info = () => server.agents.hostInfo();
  expect(info()).toEqual([
    { name: "local", roots: [dirs.projects], connected: true },
    { name: "box", roots: ["/srv/work"], command: expect.any(Array), connected: false, error: expect.any(String) },
  ]);

  // Back online: it reloads from the host's transcript and carries on.
  writeFileSync(dirs.online, "");
  expect((await server.post(`/sessions/${remote.id}/wake`)).status).toBe(200);
  await server.chat(remote.id, "back");
  expect(info()[1]).toEqual({ name: "box", roots: ["/srv/work"], command: expect.any(Array), connected: true });

  // The host's own sleep time (5 minutes) applies to its sessions; the default to the others.
  now = 6 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([remote.id]);
  expect(server.state(remote.id)).toBe("asleep");
  await server.chat(remote.id, "awake");

  // After a restart it resumes on its host.
  await server.agents.close();
  const restarted = makeServer(dirs);
  expect(restarted.agents.get(remote.id)).toMatchObject({ host: "box", state: "idle" });
  await restarted.chat(remote.id, "after restart");
});

test("an inbox entry sent while its host is unreachable is delivered once the host is reached again", async () => {
  const dirs = makeDirs();
  const server = makeServer(dirs);
  const stop = server.chain.start();
  try {
    const session = async () =>
      AgentSession.parse(await (await server.post("/sessions", { cwd: "/srv/work", host: "box" })).json());
    const [a, b] = [await session(), await session()];
    // The host goes away.
    expect((await server.post(`/sessions/${a.id}/prompt`, { text: "crash" })).status).toBe(202);
    await waitFor(() => expect(server.state(b.id)).toBe("dead"));
    rmSync(dirs.online);
    const send = (to: string, text: string) => server.chain.send({ to, from: null, kind: "message", text });
    const failures = (id: string) => server.activity.events(id).filter((e) => e.type === "inbox_waiting");
    send(a.id, "while away");
    send(b.id, "also while away");
    await waitFor(() => expect(failures(a.id)).toHaveLength(1));
    await waitFor(() => expect(failures(b.id)).toHaveLength(1));

    // Retrying while it's still unreachable delivers nothing, and logs nothing more.
    await server.chain.retry();
    expect(server.inbox.next(a.id)?.text).toBe("while away");
    expect(failures(a.id)).toHaveLength(1);

    // Back: the next retry reaches it and delivers to every session waiting on it.
    writeFileSync(dirs.online, "");
    await server.chain.retry();
    // Delivered once its prompt is taken; the crash below waits for that turn to end, or it's refused.
    await waitFor(() => {
      expect(server.inbox.next(a.id)).toBeUndefined();
      expect(server.inbox.next(b.id)).toBeUndefined();
      expect(server.state(a.id)).toBe("idle");
    });

    // Reaching the host any other way (here, a new session on it) delivers too.
    expect((await server.post(`/sessions/${a.id}/prompt`, { text: "crash" })).status).toBe(202);
    await waitFor(() => expect(server.state(a.id)).toBe("dead"));
    rmSync(dirs.online);
    send(a.id, "away again");
    await waitFor(() => expect(failures(a.id)).toHaveLength(2));
    writeFileSync(dirs.online, "");
    await session();
    await waitFor(() => expect(server.inbox.next(a.id)).toBeUndefined());
  } finally {
    stop();
  }
});

test("an agent whose host is offline says so, and a message to it waits in its inbox until the host is back", async () => {
  const dirs = makeDirs();
  const server = makeServer(dirs);
  const stop = server.chain.start();
  try {
    const remote = AgentSession.parse(await (await server.post("/sessions", { cwd: "/srv/work", host: "box" })).json());
    expect(server.agents.get(remote.id)?.offline).toBeUndefined();
    expect((await server.post(`/sessions/${remote.id}/prompt`, { text: "crash" })).status).toBe(202);
    await waitFor(() => expect(server.state(remote.id)).toBe("dead"));
    rmSync(dirs.online);
    // A chat opened now shows the log, and stays the one that's shown once the host is back.
    const shown = await server.agents.view(remote.id);

    // The send is taken, into the inbox, and the agent shows as offline.
    const res = await server.post(`/sessions/${remote.id}/prompt`, { text: "while you were away" });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ kind: "user", from: null, text: "while you were away" });
    expect(server.agents.get(remote.id)?.offline).toBe(true);
    expect(server.inbox.next(remote.id)?.text).toBe("while you were away");
    await waitFor(() => expect(server.activity.events(remote.id).some((e) => e.type === "inbox_waiting")).toBe(true));

    // Back: delivered as the user wrote it, with no inbox header.
    writeFileSync(dirs.online, "");
    await server.chain.retry();
    await waitFor(() => {
      expect(server.inbox.next(remote.id)).toBeUndefined();
      expect(server.agents.lastMessage(remote.id)).toBe("echo: while you were away");
    });
    expect(server.agents.get(remote.id)?.offline).toBeUndefined();
    expect(await server.agents.view(remote.id)).toBe(shown);
    expect(shown.lastAgentText()).toBe("echo: while you were away");
  } finally {
    stop();
  }
});
