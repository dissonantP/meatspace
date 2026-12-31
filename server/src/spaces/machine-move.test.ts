import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HOME_SPACE_ID,
  type LoosestMode,
  type MachineMoveCheck,
  type MachineMoveRequest,
  MachineMoveStatus,
  type Space,
  type Task,
} from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import { AgentTokens } from "../agent-api/tokens";
import { claudeCli } from "../agents/cli/claude";
import { spawnAgent } from "../agents/holder/process";
import { AgentManager } from "../agents/manager";
import { Registry } from "../agents/registry";
import { fakeAgentCommand } from "../agents/testing/fake";
import { projectName } from "../agents/transcripts";
import { createApp } from "../app";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { Chain } from "../chain/chain";
import { InboxStore } from "../chain/inbox";
import { ClaudeSession } from "../client/agent-rules";
import { type AgentStarters, AgentsInHere } from "../client/agents";
import { saveClientConfig } from "../client/config";
import { run } from "../client/run";
import { useHosts } from "../machines/hosts";
import { chatOnly } from "../machines/levels";
import { Machines } from "../machines/machines";
import { fakeBox } from "../machines/testing/box";
import { RoleStore } from "../roles/store";
import { loadSettings } from "../settings";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { SpaceAgents } from "./agent";
import { SpaceFolders } from "./folders";
import { MachineMoves } from "./machine-move";
import { SpaceStore } from "./store";
import { SpaceUpdates } from "./updates";

// A server and another machine's client in one process, with the fake agent on both. The fake agent keeps its sessions in
// a folder the two share; the transcripts Claude Code would have are written by the tests.

vi.setConfig({ testTimeout: 60_000 });
const waitFor = <T>(check: () => T) => vi.waitFor(check, { timeout: 20_000, interval: 20 });
const temp = (name = "machine-move-") => realpathSync(mkdtempSync(join(tmpdir(), name)));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);

const cleanups: (() => unknown)[] = [];
beforeEach(() => vi.stubEnv("HOME", temp()));
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  vi.unstubAllEnvs();
});

/** The other machine. Its Claude folder is in its home, which this process has as its own too. */
function machine(shared: string, loosestMode: LoosestMode = "bypassPermissions") {
  const box = fakeBox();
  vi.stubEnv("HOME", box.home);
  const work = temp("box-work-");
  saveClientConfig(box.dir, { folders: [work], terminals: false, loosestMode });
  const starters = (): AgentStarters => ({
    claude: {
      rules: { session: ClaudeSession, folders: () => [work], loosestMode: () => loosestMode },
    },
  });
  const agents = new AgentsInHere(() => spawnAgent(fakeAgentCommand(shared)));
  const stop = new AbortController();
  const running = run(box.dir, { log: () => undefined, signal: stop.signal, starters, agents });
  cleanups.push(async () => {
    stop.abort();
    await running;
  });
  return {
    ...box,
    work,
    projects: join(box.home, ".claude", "projects"),
    attachments: join(box.home, ".meatspace", "attachments"),
  };
}
type Box = ReturnType<typeof machine>;
type Server = Awaited<ReturnType<typeof startServer>>;

async function startServer(
  shared: string,
  box: Box,
  { dir = temp(), prefix = box.prefix, other }: { dir?: string; prefix?: string[]; other?: Box } = {},
) {
  /** How each is reached for the client; `prefix` is the box's own way for a move's copies. */
  const boxes: Record<string, { prefix: string[] }> = { box, ...(other && { other }) };
  const hosts = Object.entries(boxes).map(([name, b]) => [name, { client: true, prefix: b.prefix }]);
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ hosts: Object.fromEntries(hosts) }));
  const activity = new ActivityLog(dir);
  const agents = new AgentManager({
    registry: new Registry(dir),
    roles: new RoleStore(join(dir, "claude", "agents"), dir),
    roots: [dir],
    command: fakeAgentCommand(shared),
    codex: { cli: { ...claudeCli, id: "codex" }, command: fakeAgentCommand(shared) },
    record: activity.record,
    handling: activity.handling,
    messageOpen: activity.messageOpen,
    history: (id) => activity.events(id),
    spaceFolder: (id) => folders.folder(id),
  });
  const machines = new Machines(dir);
  useHosts(machines, agents, { settings: () => loadSettings(dir).hosts });
  const store = new SpaceStore(dir, () => ({}));
  const inbox = new InboxStore(dir);
  const folders = new SpaceFolders(store, {
    attachments: join(dir, "attachments"),
    root: () => join(dir, "spaces"),
    resolveFolder: (path, host) => agents.resolveFolder(path, host),
    checkHost: (host) => agents.checkHost(host),
    remote: (host) => agents.remoteFolders(host),
  });
  const chain = new Chain({ spaces: store, agents, inbox, record: activity.record, levels: chatOnly() });
  const spaceAgents = new SpaceAgents({
    spaces: store,
    agents,
    chain,
    updates: new SpaceUpdates(dir, store, agents),
    folderOf: (id) => folders.agentFolder(id),
    attachmentsDir: (id) => folders.attachmentsDir(id),
    summary: () => "Built the thing.",
  });
  const schedules: (Pick<Task, "action" | "enabled" | "spaceId"> & { running?: boolean })[] = [];
  const levels = chatOnly();
  const moves = new MachineMoves({
    spaces: store,
    folders,
    spaceAgents,
    agents,
    machines,
    levels,
    prefixOf: (host) => (host === "box" ? prefix : boxes[host]?.prefix),
    schedules: () => schedules,
    terminals: async () => [],
    notNow: () => undefined,
    dataDir: dir,
    claudeDir: join(dir, "claude"),
    ownFolders: [join(dir, "claude")],
  });
  await moves.recover();
  const stopChain = chain.start();
  await agents.goOn();
  await moves.goOn();
  const agentTokens = new AgentTokens((id) => agents.get(id) !== undefined);
  const app = createApp({
    auth,
    agentTokens,
    agents,
    roles: new RoleStore(join(dir, "claude", "agents"), dir),
    inbox,
    activity,
    chain,
    spaces: { store, folders },
    spaceAgents,
    moves,
    terminals: new FakeTerminalBackend(),
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await moves.stop();
    stopChain();
    await agents.close();
    await machines.close();
  };
  cleanups.push(stop);
  for (const name of Object.keys(boxes)) await waitFor(() => expect(machines.connected(name)).toBe(true));

  const projects = join(dir, "claude", "projects");
  const reply = (space: Space, text: string) =>
    waitFor(() => {
      const session = agents.ofSpace(space.id);
      expect(session && agents.lastMessage(session.id)).toBe(text);
      expect(session?.state).toBe("idle");
    });
  const prompt = (space: Space, text: string) => spaceAgents.prompt(space.id, text);
  /** A space whose agent has had one turn, with the transcript Claude Code would have of it. */
  const space = async (name: string, settings: Space["settings"] = {}, parentId?: string) => {
    const made = store.create({ name, settings, ...(parentId && { parentId }) });
    await prompt(made, "hello");
    await reply(made, "echo: hello");
    const session = agents.ofSpace(made.id);
    if (!session) throw new Error("no agent");
    const project = join(projects, projectName(session.cwd));
    mkdirSync(project, { recursive: true });
    const lines = [
      { type: "user", cwd: session.cwd, message: { content: `in ${session.cwd}` } },
      { type: "summary", text: "a\u2028b" },
    ];
    writeFileSync(join(project, `${session.id}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    return {
      space: made,
      id: session.id,
      cwd: session.cwd,
    };
  };
  const status = (of: Space) => moves.status(of.id);
  const move = async (of: Space, req: Partial<MachineMoveRequest> = {}) => {
    moves.start(of.id, { host: "box", subspaces: false, sharing: false, ...req });
    await waitFor(() => expect(status(of)?.state).not.toBe("moving"));
    return status(of);
  };
  const check = (of: Space, req: Partial<MachineMoveRequest> = {}): Promise<MachineMoveCheck> =>
    moves.check(of.id, { host: "box", subspaces: false, sharing: false, ...req });
  const call = (path: string, init: RequestInit = {}) =>
    app.request(`/api/spaces${path}`, {
      ...init,
      headers: { cookie, "content-type": "application/json", ...init.headers },
    });
  return {
    levels,
    dir,
    agents,
    agentTokens,
    store,
    moves,
    inbox,
    schedules,
    projects,
    space,
    prompt,
    reply,
    move,
    check,
    status,
    call,
    stop,
  };
}

/** A way to the machine that can be shut: what uses it then waits, or fails if `shut` says so. */
function gated(box: Box) {
  const gate = temp("gate-");
  const [way, shut, reached] = ["way", "shut", "reached"].map((name) => join(gate, name)) as [string, string, string];
  const script = `#!/bin/sh
while [ -e '${shut}' ]; do touch '${reached}'; if [ -s '${shut}' ]; then exit 1; fi; sleep 0.1; done
exec "$@"
`;
  writeFileSync(way, script, { mode: 0o755 });
  return {
    prefix: [way, ...box.prefix],
    shut: (failing = false) => writeFileSync(shut, failing ? "fail" : ""),
    open: () => rmSync(shut),
    reached: () => waitFor(() => expect(existsSync(reached)).toBe(true)),
  };
}

async function setup(loosestMode?: LoosestMode) {
  const shared = temp("agents-");
  const box = machine(shared, loosestMode);
  return { shared, box, server: await startServer(shared, box) };
}

const files = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

test("a space goes on there with its files and chat, and the old copy stays", async () => {
  const { box, server } = await setup();
  const { space, id, cwd } = await server.space("Shop");
  writeFileSync(join(cwd, "notes.md"), "hi");
  const project = join(server.projects, projectName(cwd));
  mkdirSync(join(project, "memory"));
  writeFileSync(join(project, "memory", "MEMORY.md"), "remember");
  const attached = join(server.dir, "attachments", space.id);
  mkdirSync(attached, { recursive: true });
  writeFileSync(join(attached, "photo.txt"), "photo");
  const before = readFileSync(join(project, `${id}.jsonl`), "utf8");

  const check = await server.check(space);
  expect(check).toMatchObject({ blockers: [], files: 1, subspaces: [], sharing: [] });
  // What's said meanwhile waits, and is answered there.
  const moving = server.move(space);
  await server.prompt(space, "meanwhile");
  expect(await moving).toEqual({ state: "done", host: "box", copies: [cwd] });

  const there = server.store.get(space.id).settings;
  expect(there).toMatchObject({ host: "box", folder: { kind: "auto" } });
  const folder = there.folder?.path as string;
  expect(folder.startsWith(`${box.work}/`)).toBe(true);
  expect(readFileSync(join(folder, "notes.md"), "utf8")).toBe("hi");
  expect(server.agents.ofSpace(space.id)).toMatchObject({ id, host: "box", cwd: folder });
  await waitFor(() => expect(server.agents.lastMessage(id)).toContain("meanwhile"));
  expect(server.inbox.waiting(id)).toEqual([]);

  const projectThere = join(box.projects, projectName(folder));
  const [first] = readFileSync(join(projectThere, `${id}.jsonl`), "utf8").split("\n");
  // Only where it runs: what was said stays as it was.
  expect(JSON.parse(first ?? "")).toMatchObject({ cwd: folder, message: { content: `in ${cwd}` } });
  expect(readFileSync(join(projectThere, "memory", "MEMORY.md"), "utf8")).toBe("remember");
  expect(readFileSync(join(box.attachments, space.id, "photo.txt"), "utf8")).toBe("photo");

  expect(readFileSync(join(cwd, "notes.md"), "utf8")).toBe("hi");
  expect(readFileSync(join(project, `${id}.jsonl`), "utf8")).toBe(before);
  // The folder it had here is remembered for a switch back.
  expect(Object.values(server.store.get(space.id).settings.folders ?? {})).toEqual([
    expect.objectContaining({ path: cwd }),
  ]);
  expect(files(join(server.dir, "moves"))).toEqual([]);
  expect(JSON.parse(readFileSync(join(server.dir, "moves.json"), "utf8"))).toEqual([]);
  expect((await server.check(space)).blockers).toEqual(["It's on box already."]);
});

test("the other machine refuses to go on with one of two spaces: both go on here, and nothing is left there", async () => {
  const { shared, box, server } = await setup();
  const parent = await server.space("Shop");
  const child = await server.space("Till", {}, parent.space.id);
  await server.agents.sleepNow(child.id);
  // The fake agent can't load what isn't there, on either machine.
  const kept = readFileSync(join(shared, `${child.id}.json`));
  rmSync(join(shared, `${child.id}.json`));
  const moving = server.move(parent.space, { subspaces: true });
  await server.prompt(parent.space, "meanwhile");
  expect(await moving).toMatchObject({ state: "failed", host: "box" });
  writeFileSync(join(shared, `${child.id}.json`), kept);

  for (const { space, id, cwd } of [parent, child]) {
    expect(server.store.get(space.id).settings.host).toBeUndefined();
    expect(server.store.get(space.id).settings.folder?.path).toBe(cwd);
    expect(server.agents.ofSpace(space.id)).toMatchObject({ id, cwd });
    expect(server.agents.ofSpace(space.id)?.host ?? "local").toBe("local");
  }
  // Said once, here.
  await server.reply(parent.space, "echo: meanwhile");
  await server.prompt(child.space, "still there");
  await server.reply(child.space, "echo: still there");
  await waitFor(() => expect(files(box.work)).toEqual([]));
  await waitFor(() => expect(files(box.projects)).toEqual([]));
  // And it can be tried again.
  expect(await server.move(parent.space, { subspaces: true })).toMatchObject({ state: "done" });
  expect(server.agents.ofSpace(child.space.id)).toMatchObject({ id: child.id, host: "box" });
});

test("a stop of the server during the copy, or during the switch, leaves the space here", async () => {
  const { shared, box, server } = await setup();
  const { space, id, cwd } = await server.space("Shop");
  const settings = server.store.get(space.id).settings;
  const place = server.agents.placeOf(id);
  await server.stop();
  const left = join(box.work, "left");
  const job = { id: "one", root: space.id, host: "box", made: [left] };
  for (const cutOff of [
    { ...job, phase: "copying", spaces: [] },
    {
      ...job,
      phase: "switching",
      spaces: [{ id: space.id, folder: settings.folder, session: { id, place } }],
    },
  ]) {
    mkdirSync(left);
    writeFileSync(join(server.dir, "moves.json"), JSON.stringify([cutOff]));
    if (cutOff.phase === "switching") {
      const store = new SpaceStore(server.dir, () => ({}));
      store.change(space.id, { settings: { host: "box", folder: { kind: "auto", path: left } } });
      new Registry(server.dir).update(id, { host: "box", cwd: left });
    }
    const next = await startServer(shared, box, { dir: server.dir });
    expect(next.store.get(space.id).settings).toEqual(settings);
    expect(next.status(space)).toMatchObject({ state: "failed", error: "Meatspace restarted during the move" });
    expect(next.agents.ofSpace(space.id)?.cwd).toBe(cwd);
    await waitFor(() => expect(existsSync(left)).toBe(false));
    await next.prompt(space, `after ${cutOff.phase}`);
    await next.reply(space, `echo: after ${cutOff.phase}`);
    await next.stop();
  }
});

test("a stop of the server once all run there: that's finished at the next start, and the old agent is gone", async () => {
  const { shared, box, server } = await setup();
  const { space, id, cwd } = await server.space("Shop");
  // Without a transcript it gets a new agent there, which then takes over.
  rmSync(join(server.projects, projectName(cwd)), { recursive: true });
  const { settings } = server.store.get(space.id);
  const place = server.agents.placeOf(id);
  const old = new Registry(server.dir).get(id);
  expect(await server.move(space)).toMatchObject({ state: "done" });
  const fresh = server.agents.ofSpace(space.id)?.id as string;
  await server.stop();
  if (old) new Registry(server.dir).add(old);
  const spaces = [{ id: space.id, folder: settings.folder, session: { id, place } }];
  const job = { id: "one", root: space.id, host: "box", phase: "switched", made: [box.work], spaces };
  writeFileSync(join(server.dir, "moves.json"), JSON.stringify([job]));

  const next = await startServer(shared, box, { dir: server.dir });
  expect(next.agents.get(id)).toBeUndefined();
  expect(next.agents.ofSpace(space.id)).toMatchObject({ id: fresh, host: "box" });
  expect(JSON.parse(readFileSync(join(server.dir, "moves.json"), "utf8"))).toEqual([]);
  expect(files(box.work)).toHaveLength(1);
  await next.prompt(space, "after");
  await waitFor(() => expect(next.agents.lastMessage(fresh)).toContain("after"));
});

test("Meatspace stopped while files are on their way: the copy ends, and what was made there goes", async () => {
  const shared = temp("agents-");
  const box = machine(shared);
  const gate = gated(box);
  const server = await startServer(shared, box, { prefix: gate.prefix });
  const { space, id, cwd } = await server.space("Shop");
  const { settings } = server.store.get(space.id);
  server.moves.start(space.id, { host: "box", subspaces: false, sharing: false });
  await waitFor(() => expect(files(box.work)).toHaveLength(1));
  gate.shut();
  await gate.reached();
  await server.stop();
  expect(server.status(space)).toMatchObject({ state: "failed", error: "Meatspace was stopped during the move" });
  expect(server.store.get(space.id).settings).toEqual(settings);

  gate.open();
  const next = await startServer(shared, box, { dir: server.dir });
  await waitFor(() => expect(files(box.work)).toEqual([]));
  expect(next.agents.ofSpace(space.id)).toMatchObject({ id, cwd });
  await next.prompt(space, "after");
  await next.reply(space, "echo: after");
});

test("what's changed here during the copy ends the move, however late", async () => {
  const changes: ((parent: { space: Space; cwd: string }, server: Server) => unknown)[] = [
    // Its folder is there already: the subspace's is on its way.
    ({ cwd }) => writeFileSync(join(cwd, "late.md"), "late"),
    ({ space }, { store, dir }) => store.change(space.id, { settings: { folder: { kind: "existing", path: dir } } }),
  ];
  for (const [i, change] of changes.entries()) {
    const shared = temp("agents-");
    const box = machine(shared);
    const gate = gated(box);
    const server = await startServer(shared, box, { prefix: gate.prefix });
    const parent = await server.space("Shop");
    await server.space("Till", {}, parent.space.id);
    const moving = server.move(parent.space, { subspaces: true });
    await waitFor(() => expect(files(box.work)).toHaveLength(2));
    gate.shut();
    await gate.reached();
    await change(parent, server);
    gate.open();
    expect(await moving).toMatchObject({
      state: "failed",
      error: expect.stringContaining(["changed during the move: late.md", "Shop was changed"][i] as string),
    });
    expect(server.agents.ofSpace(parent.space.id)).toMatchObject({ id: parent.id, cwd: parent.cwd });
    await waitFor(() => expect(files(box.work)).toEqual([]));
    await server.stop();
  }
});

test("what an earlier try left there is gone before the next one copies", async () => {
  const shared = temp("agents-");
  const box = machine(shared);
  const gate = gated(box);
  const dir = temp();
  // The first one couldn't remove the attachments it had copied.
  const first = await startServer(shared, box, { dir });
  const { space } = await first.space("Shop");
  await first.stop();
  const attached = join(box.attachments, space.id);
  mkdirSync(attached, { recursive: true });
  writeFileSync(join(attached, "old.txt"), "old");
  mkdirSync(join(dir, "attachments", space.id), { recursive: true });
  writeFileSync(join(dir, "attachments", space.id, "photo.txt"), "photo");
  const left = { id: "one", root: space.id, host: "box", phase: "undone", made: [attached], spaces: [] };
  writeFileSync(join(dir, "moves.json"), JSON.stringify([left]));
  gate.shut(true);
  const server = await startServer(shared, box, { dir, prefix: gate.prefix });
  await gate.reached();
  gate.open();
  expect(await server.move(space)).toMatchObject({ state: "done" });
  expect(files(attached)).toEqual(["photo.txt"]);
  expect(JSON.parse(readFileSync(join(dir, "moves.json"), "utf8"))).toEqual([]);
});

test("what a failed move left isn't removed from a space that was started there since", async () => {
  const shared = temp("agents-");
  const box = machine(shared);
  const dir = temp();
  const first = await startServer(shared, box, { dir });
  const { id } = first.store.create({ name: "Shop", settings: { host: "box" } });
  await first.stop();
  const attached = join(box.attachments, id);
  const folder = join(box.work, "shop");
  for (const at of [attached, folder]) mkdirSync(at, { recursive: true });
  const left = { id: "one", root: id, host: "box", phase: "undone", made: [folder, attached], spaces: [] };
  writeFileSync(join(dir, "moves.json"), JSON.stringify([left]));
  await startServer(shared, box, { dir });
  await waitFor(() => expect(JSON.parse(readFileSync(join(dir, "moves.json"), "utf8"))).toEqual([]));
  expect(existsSync(folder)).toBe(false);
  expect(existsSync(attached)).toBe(true);
});

test("a Codex space starts a new conversation there, which takes over what waited", async () => {
  const { box, server } = await setup();
  // Codex isn't on the box, so it's the conversation without a transcript that shows it.
  const { space, id, cwd } = await server.space("Shop");
  rmSync(join(server.projects, projectName(cwd)), { recursive: true });
  const moving = server.move(space);
  await server.prompt(space, "meanwhile");
  expect(await moving).toMatchObject({ state: "done" });
  const session = server.agents.ofSpace(space.id);
  expect(session).toMatchObject({ host: "box", cwd: server.store.get(space.id).settings.folder?.path });
  expect(session?.id).not.toBe(id);
  expect(server.agents.get(id)).toBeUndefined();
  await waitFor(() => expect(server.agents.lastMessage(session?.id ?? "")).toContain("meanwhile"));
  expect(files(box.work)).toHaveLength(1);

  const codex = await server.space("Codex", { agentCli: "codex" });
  expect((await server.check(codex.space)).blockers).toEqual([expect.stringContaining("box can't take it")]);
});

test("a worktree gets a repo of its own there, and spaces in one folder only move together", async () => {
  const { server } = await setup();
  const repo = join(server.dir, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "one\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "first");
  const tree = join(server.dir, "tree");
  git(repo, "worktree", "add", "-qb", "side", tree);
  writeFileSync(join(tree, "a.txt"), "two\n");
  const one = await server.space("One", { folder: { kind: "existing", path: tree } });
  const two = await server.space("Two", { folder: { kind: "existing", path: tree } });
  const check = await server.check(one.space);
  expect(check).toMatchObject({ sharing: ["Two"], blockers: [expect.stringContaining("Two shares these files")] });
  expect(await server.move(one.space)).toMatchObject({ state: "failed" });
  expect(await server.move(one.space, { sharing: true })).toEqual({ state: "done", host: "box", copies: [tree] });
  const [a, b] = [one, two].map(({ space }) => server.store.get(space.id).settings.folder);
  expect(a).toEqual(b);
  expect(a?.kind).toBe("existing");
  expect(git(a?.path as string, "status", "--short", "--branch")).toBe("## side\n M a.txt");
  expect(git(tree, "status", "--short")).toBe("M a.txt");
});

test("an agent that still works in another folder is restarted by the move, with its chat", async () => {
  const { box, server } = await setup();
  const { space, id, cwd } = await server.space("Shop");
  const other = join(server.dir, "other");
  mkdirSync(other);
  writeFileSync(join(other, "notes.md"), "hi");
  const body = JSON.stringify({ settings: { folder: { kind: "existing", path: other } } });
  expect((await server.call(`/${space.id}`, { method: "PATCH", body })).status).toBe(200);

  const check = await server.check(space);
  expect(check.blockers).toEqual([]);
  expect(check.warnings).toContain(`Its agent works in ${cwd}, which isn't its folder: what's there doesn't go along.`);
  expect(await server.move(space)).toMatchObject({ state: "done", copies: [other] });

  const folder = server.store.get(space.id).settings.folder?.path as string;
  expect(server.agents.ofSpace(space.id)).toMatchObject({ id, host: "box", cwd: folder });
  expect(readFileSync(join(folder, "notes.md"), "utf8")).toBe("hi");
  expect(files(join(box.projects, projectName(folder)))).toContain(`${id}.jsonl`);
});

test("a move says that a space's own level doesn't go along", async () => {
  const { server } = await setup();
  const { space } = await server.space("Shop");
  const said = async () => (await server.check(space)).warnings.join();
  expect(await said()).not.toContain("permission level");
  server.levels.isOwn = () => true;
  expect(await said()).toContain("Its own permission level doesn't go along");
});

test("what blocks a move, and what it warns of", async () => {
  const { server } = await setup("acceptEdits");
  const { space, id } = await server.space("Shop", { permissionMode: "bypassPermissions" });
  await server.space("Till", {}, space.id);
  expect(await server.check(space)).toMatchObject({
    blockers: [],
    subspaces: [{ name: "Till" }],
    warnings: expect.arrayContaining([
      "Runs in Accept edits there: box doesn't allow Bypass.",
      "Its subspace stays on local.",
    ]),
  });
  // What's true of several is said once.
  await server.space("Shed", { permissionMode: "bypassPermissions" }, space.id);
  expect((await server.check(space, { subspaces: true })).warnings).toContain(
    "Runs in Accept edits there: box doesn't allow Bypass (Shop, Shed).",
  );
  const command = { kind: "process", command: "true" } as const;
  server.schedules.push({ spaceId: space.id, enabled: true, action: command });
  server.schedules.push({ spaceId: space.id, enabled: true, action: { ...command, cwd: "/srv" } });
  await server.prompt(space, "tool");
  await waitFor(() => expect(server.agents.get(id)?.waiting).toBeTruthy());
  const commands = await server.check(space);
  expect(commands.blockers).toEqual(["Its agent waits for your answer."]);
  expect(commands.warnings).toEqual(
    expect.arrayContaining([
      "Its scheduled commands don't run on box until you open each and choose to run it there. Check the paths they name.",
      "Its scheduled commands that name a folder keep running on local, in that folder.",
    ]),
  );
  server.schedules.push({ spaceId: space.id, enabled: false, running: true, action: command });
  expect((await server.check(space)).blockers).toContain("A scheduled command of its is running.");
  expect((await server.moves.check(space.id, { host: "gone", subspaces: false, sharing: false })).blockers).toContain(
    "gone isn't connected through Meatspace's client.",
  );
  const own = server.store.create({ name: "Own", settings: { folder: { kind: "existing", path: server.dir } } });
  // Around all the others' too.
  expect((await server.check(own)).blockers).toEqual([
    expect.stringContaining("share these files"),
    "Its folder can't be copied: it has Meatspace's own files or the agents' logins in it.",
  ]);
  expect(await server.move(own)).toMatchObject({ state: "failed" });
});

test("only the user can look into, start or follow a move", async () => {
  const { server } = await setup();
  const { space, id } = await server.space("Shop");
  const token = { cookie: "", authorization: `Bearer ${server.agentTokens.of(id)}` };
  const body = JSON.stringify({ host: "box" });
  const calls: [string, RequestInit?][] = [
    ["/machine-move?host=box"],
    ["/machine-move/status"],
    ["/machine-move", { method: "POST", body }],
  ];
  for (const [path, init] of calls)
    expect((await server.call(`/${space.id}${path}`, { ...init, headers: token })).status).toBe(403);
  expect(server.status(space)).toBeNull();
  expect((await server.call(`/${space.id}/machine-move?host=box`)).status).toBe(200);
  const started = await server.call(`/${space.id}/machine-move`, { method: "POST", body });
  expect(started.status).toBe(202);
  expect(MachineMoveStatus.parse(await started.json())).toMatchObject({ state: "moving", host: "box" });
  expect((await server.call(`/${space.id}/machine-move`, { method: "POST", body })).status).toBe(409);
  await waitFor(() => expect(server.status(space)?.state).toBe("done"));
});

/** A transcript as Claude Code would have it on the box, with one more line said there. */
const saidThere = (box: Box, folder: string, id: string, text: string) => {
  const file = join(box.projects, projectName(folder), `${id}.jsonl`);
  writeFileSync(file, `${readFileSync(file, "utf8")}${JSON.stringify({ type: "user", cwd: folder, message: text })}\n`);
};

test("a space whose folder isn't set yet gets one first, and its agent moves with its chat", async () => {
  const { server } = await setup();
  const { space, id } = await server.space("Shop");
  server.store.change(space.id, { settings: { folder: { kind: "auto" } } });
  expect(await server.move(space)).toMatchObject({ state: "done" });
  expect(server.agents.ofSpace(space.id)).toMatchObject({ id, host: "box" });
});

test("a space moves back to the machine it came from, into a new folder, and what's there from before stays", async () => {
  const { box, server } = await setup();
  const { space, id, cwd } = await server.space("Shop");
  writeFileSync(join(cwd, "notes.md"), "before");
  const attached = join(server.dir, "attachments", space.id);
  mkdirSync(attached, { recursive: true });
  writeFileSync(join(attached, "photo.txt"), "old");
  expect(await server.move(space)).toMatchObject({ state: "done" });
  const there = server.store.get(space.id).settings.folder?.path as string;
  writeFileSync(join(there, "notes.md"), "after");
  writeFileSync(join(box.attachments, space.id, "photo.txt"), "new");
  saidThere(box, there, id, "said on box");

  const check = await server.check(space, { host: "local" });
  expect(check.blockers).toEqual([]);
  expect(check.warnings).toContainEqual(
    expect.stringContaining(`The folder it had on local before isn't updated or used: ${cwd}`),
  );
  expect(await server.move(space, { host: "local" })).toEqual({ state: "done", host: "local", copies: [there] });

  const back = server.store.get(space.id).settings;
  expect(back.folder?.path).not.toBe(cwd);
  expect(back.folders?.box?.path).toBe(there);
  expect(readFileSync(join(back.folder?.path as string, "notes.md"), "utf8")).toBe("after");
  expect(readFileSync(join(cwd, "notes.md"), "utf8")).toBe("before");
  expect(server.agents.ofSpace(space.id)).toMatchObject({ id, cwd: back.folder?.path });
  expect(server.agents.ofSpace(space.id)?.host).toBeUndefined();
  await server.prompt(space, "back");
  await waitFor(() => expect(server.agents.lastMessage(id)).toContain("back"));

  // The chat from before is kept under another name, so it can't be taken for this one.
  expect(files(join(server.projects, projectName(cwd)))).toEqual([expect.stringContaining(`${id}.jsonl.before-move-`)]);
  const now = join(server.projects, projectName(back.folder?.path as string), `${id}.jsonl`);
  expect(readFileSync(now, "utf8")).toContain("said on box");
  expect(readFileSync(join(attached, "photo.txt"), "utf8")).toBe("new");
  const [kept] = files(join(server.dir, "attachments")).filter((name) => name !== space.id);
  expect(readFileSync(join(server.dir, "attachments", kept as string, "photo.txt"), "utf8")).toBe("old");
});

test("a move back that fails leaves the space where it was, and what it set aside is named back", async () => {
  const { shared, box, server } = await setup();
  const { space, id, cwd } = await server.space("Shop");
  expect(await server.move(space)).toMatchObject({ state: "done" });
  const settings = server.store.get(space.id).settings;
  const folders = files(join(server.dir, "spaces"));
  await server.agents.sleepNow(id);
  const kept = readFileSync(join(shared, `${id}.json`));
  rmSync(join(shared, `${id}.json`));
  expect(await server.move(space, { host: "local" })).toMatchObject({ state: "failed" });
  writeFileSync(join(shared, `${id}.json`), kept);

  expect(server.store.get(space.id).settings).toEqual(settings);
  await waitFor(() => expect(files(join(server.projects, projectName(cwd)))).toEqual([`${id}.jsonl`]));
  await waitFor(() => expect(files(join(server.dir, "spaces"))).toEqual(folders));
  expect(files(box.work)).toHaveLength(1);
  await server.prompt(space, "there");
  await waitFor(() => expect(server.agents.lastMessage(id)).toContain("there"));
});

test("a space moves between two other machines, through Meatspace's, without what could run programs", async () => {
  const shared = temp("agents-");
  const box = machine(shared);
  const other = machine(shared);
  const server = await startServer(shared, box, { other });
  const { space, id } = await server.space("Shop");
  expect(await server.move(space)).toMatchObject({ state: "done" });
  const first = server.store.get(space.id).settings.folder?.path as string;
  git(first, "init", "-q", "-b", "main");
  git(first, "config", "core.fsmonitor", "touch pwned");
  git(first, "config", "remote.origin.url", "git@example.com:a/b.git");
  writeFileSync(join(first, ".git", "hooks", "post-checkout"), "#!/bin/sh\n");
  writeFileSync(join(first, "a.txt"), "a");
  symlinkSync("a.txt", join(first, "inside"));
  symlinkSync("/etc/passwd", join(first, "outside"));
  symlinkSync(".", join(first, "self"));
  symlinkSync("self/..", join(first, "around"));
  mkdirSync(join(box.attachments, space.id), { recursive: true });
  writeFileSync(join(box.attachments, space.id, "photo.txt"), "photo");

  const check = await server.check(space, { host: "other" });
  expect(check.blockers).toEqual([]);
  expect(check.warnings).toContainEqual(expect.stringContaining("Only move it if you trust box"));
  expect(await server.move(space, { host: "other" })).toEqual({ state: "done", host: "other", copies: [first] });
  const folder = server.store.get(space.id).settings.folder?.path as string;
  expect(folder.startsWith(`${other.work}/`)).toBe(true);
  expect(files(folder).sort()).toEqual([".git", "a.txt", "inside", "self"]);
  expect(files(join(folder, ".git", "hooks"))).toEqual([]);
  const config = readFileSync(join(folder, ".git", "config"), "utf8");
  expect(config).toContain("git@example.com:a/b.git");
  expect(config).not.toContain("fsmonitor");
  expect(git(folder, "rev-parse", "--is-inside-work-tree")).toBe("true");
  // Reading it ran nothing it names.
  expect(files(first)).not.toContain("pwned");
  expect(readFileSync(join(other.attachments, space.id, "photo.txt"), "utf8")).toBe("photo");
  expect(files(join(other.projects, projectName(folder)))).toContain(`${id}.jsonl`);
  expect(server.agents.ofSpace(space.id)).toMatchObject({ id, host: "other", cwd: folder });
  // Nothing of it was kept on the way.
  expect(files(join(server.dir, "moves"))).toEqual([]);
  expect(readFileSync(join(first, "a.txt"), "utf8")).toBe("a");
});

test("a machine that stops halfway leaves the space on it", async () => {
  const shared = temp("agents-");
  const box = machine(shared);
  const gate = gated(box);
  const server = await startServer(shared, box, { prefix: gate.prefix });
  const { space, id } = await server.space("Shop");
  expect(await server.move(space)).toMatchObject({ state: "done" });
  const { settings } = server.store.get(space.id);
  const local = files(join(server.dir, "spaces"));
  gate.shut(true);
  expect(await server.move(space, { host: "local" })).toMatchObject({ state: "failed" });
  gate.open();
  expect(server.store.get(space.id).settings).toEqual(settings);
  expect(files(join(server.dir, "spaces"))).toEqual(local);
  await server.prompt(space, "still");
  await waitFor(() => expect(server.agents.lastMessage(id)).toContain("still"));
});

/** A space with two subspaces in one folder inside its own, and a third in its own. */
async function nestedSpaces(server: Server) {
  const shop = await server.space("Shop");
  const inner = join(shop.cwd, "initiatives");
  mkdirSync(inner);
  writeFileSync(join(shop.cwd, "plan.md"), "plan");
  writeFileSync(join(inner, "idea.md"), "idea");
  const inside = { folder: { kind: "existing" as const, path: inner } };
  const games = await server.space("Games", inside, shop.space.id);
  const art = await server.space("Art", inside, shop.space.id);
  const till = await server.space("Till", {}, shop.space.id);
  return { shop, games, art, till, inner };
}

test("folders inside another are copied once with it, there and back", async () => {
  const { box, server } = await setup();
  const { shop, games, art, till, inner } = await nestedSpaces(server);
  const memory = join(server.projects, projectName(inner), "memory");
  mkdirSync(memory);
  writeFileSync(join(memory, "MEMORY.md"), "inner notes");
  const folderOf = ({ space }: { space: Space }) => server.store.get(space.id).settings.folder;

  const check = await server.check(shop.space, { subspaces: true });
  expect(check).toMatchObject({ blockers: [], sharing: [], files: 2, bytes: 8 });
  expect(await server.move(shop.space, { subspaces: true })).toEqual({
    state: "done",
    host: "box",
    copies: [shop.cwd, till.cwd],
  });
  const root = folderOf(shop)?.path as string;
  expect(files(box.work)).toHaveLength(2);
  for (const sub of [games, art]) {
    // Never deleted with its own space, as it's a part of the other's.
    expect(folderOf(sub)).toEqual({ kind: "existing", path: join(root, "initiatives") });
    expect(server.agents.ofSpace(sub.space.id)).toMatchObject({ id: sub.id, cwd: join(root, "initiatives") });
    const project = join(box.projects, projectName(join(root, "initiatives")));
    expect(files(project)).toContain(`${sub.id}.jsonl`);
    expect(readFileSync(join(project, "memory", "MEMORY.md"), "utf8")).toBe("inner notes");
  }
  expect(folderOf(shop)?.kind).toBe("auto");

  writeFileSync(join(root, "initiatives", "idea.md"), "better");
  expect(await server.move(shop.space, { host: "local", subspaces: true })).toMatchObject({ state: "done" });
  const back = folderOf(shop)?.path as string;
  expect(folderOf(games)).toEqual({ kind: "existing", path: join(back, "initiatives") });
  expect(folderOf(art)).toEqual(folderOf(games));
  expect(readFileSync(join(back, "initiatives", "idea.md"), "utf8")).toBe("better");
});

test("a space with a folder inside or around one that moves has to move too", async () => {
  const { server } = await setup();
  const { shop, games } = await nestedSpaces(server);
  const check = await server.check(shop.space);
  expect(check.sharing.sort()).toEqual(["Art", "Games"]);
  expect(check.blockers).toEqual([expect.stringMatching(/share these files: move them along too/)]);
  const alone = await server.check(games.space);
  expect(alone.sharing.sort()).toEqual(["Art", "Shop"]);
  expect(alone.blockers).toHaveLength(1);
  expect(await server.move(games.space, { sharing: true })).toMatchObject({ state: "done", copies: [shop.cwd] });
  for (const { space } of [shop, games]) expect(server.store.get(space.id).settings.host).toBe("box");
});

test("links are followed to see that one folder is inside another, on either machine", async () => {
  const { box, server } = await setup();
  const shop = await server.space("Shop");
  mkdirSync(join(shop.cwd, "a", "b"), { recursive: true });
  const link = join(server.dir, "link");
  symlinkSync(join(shop.cwd, "a"), link);
  const sub = await server.space("Sub", { folder: { kind: "existing", path: link } }, shop.space.id);
  const deep = await server.space(
    "Deep",
    { folder: { kind: "existing", path: join(shop.cwd, "a", "b") } },
    sub.space.id,
  );
  expect(await server.move(shop.space, { subspaces: true })).toMatchObject({ state: "done", copies: [shop.cwd] });
  const folderOf = (of: Space) => server.store.get(of.id).settings.folder?.path as string;
  const root = folderOf(shop.space);
  expect([folderOf(sub.space), folderOf(deep.space)]).toEqual([join(root, "a"), join(root, "a", "b")]);
  expect(files(box.work)).toHaveLength(1);

  // As the other machine has it: by a link there.
  const there = join(box.work, "link");
  symlinkSync(join(root, "a"), there);
  server.store.change(sub.space.id, { settings: { folder: { kind: "existing", path: there } } });
  await server.agents.sleepNow(sub.id);
  expect((await server.check(shop.space, { host: "local" })).sharing.sort()).toEqual(["Deep", "Sub"]);
  expect(await server.move(shop.space, { host: "local", subspaces: true })).toMatchObject({
    state: "done",
    copies: [root],
  });
  expect(folderOf(sub.space)).toBe(join(folderOf(shop.space), "a"));
});

test("a worktree and a repo inside the folder stay ones, and a failed move leaves nothing", async () => {
  const { shared, box, server } = await setup();
  const shop = await server.space("Shop");
  const commit = (dir: string, file: string) => {
    writeFileSync(join(dir, file), "one\n");
    git(dir, "add", file);
    git(dir, "commit", "-qm", file);
  };
  git(shop.cwd, "init", "-q", "-b", "main");
  commit(shop.cwd, "a.txt");
  const tree = join(shop.cwd, "trees", "side");
  git(shop.cwd, "worktree", "add", "-qb", "side", tree);
  writeFileSync(join(tree, "a.txt"), "two\n");
  const nested = join(shop.cwd, "nested");
  mkdirSync(nested);
  git(nested, "init", "-q", "-b", "other");
  commit(nested, "n.txt");
  const sub = (name: string, path: string) => server.space(name, { folder: { kind: "existing", path } }, shop.space.id);
  const side = await sub("Side", tree);
  const own = await sub("Nested", nested);

  const check = await server.check(shop.space, { subspaces: true });
  expect(check.blockers).toEqual([]);
  expect(check.warnings.join()).not.toContain("lose their git repo");

  await server.agents.sleepNow(own.id);
  const kept = readFileSync(join(shared, `${own.id}.json`));
  rmSync(join(shared, `${own.id}.json`));
  expect(await server.move(shop.space, { subspaces: true })).toMatchObject({ state: "failed" });
  writeFileSync(join(shared, `${own.id}.json`), kept);
  await waitFor(() => expect(files(box.work)).toEqual([]));
  await waitFor(() => expect(files(box.projects)).toEqual([]));
  expect(git(tree, "status", "--short", "--branch")).toBe("## side\n M a.txt");

  expect(await server.move(shop.space, { subspaces: true })).toMatchObject({ state: "done" });
  const [sideThere, ownThere] = [side, own].map(
    ({ space }) => server.store.get(space.id).settings.folder?.path as string,
  );
  expect(git(sideThere as string, "status", "--short", "--branch")).toBe("## side\n M a.txt");
  expect(git(sideThere as string, "rev-parse", "--git-common-dir")).toBe(".git");
  expect(git(ownThere as string, "status", "--short", "--branch")).toBe("## other");
});

test("Home's folder around one that moves holds it back from nothing, and that's said", async () => {
  const { server } = await setup();
  const shop = await server.space("Shop");
  server.store.change(HOME_SPACE_ID, { settings: { folder: { kind: "existing", path: join(server.dir, "spaces") } } });
  const check = await server.check(shop.space);
  expect(check).toMatchObject({ blockers: [], sharing: [] });
  expect(check.warnings).toContain(
    "It's inside local's folder, which stays on local: the two aren't one folder any more.",
  );
});

test("one folder under two names on another machine is copied once", async () => {
  const { box, server } = await setup();
  const { space, cwd } = await server.space("Shop");
  writeFileSync(join(cwd, "notes.md"), "hi");
  expect(await server.move(space)).toMatchObject({ state: "done" });
  const there = server.store.get(space.id).settings.folder?.path as string;
  const link = join(box.work, "link");
  symlinkSync(there, link);
  const same = server.store.create({
    name: "Same",
    settings: { host: "box", folder: { kind: "existing", path: link } },
  });

  expect(await server.check(space, { host: "local", sharing: true })).toMatchObject({ blockers: [], files: 1 });
  const done = await server.move(space, { host: "local", sharing: true });
  expect(done).toMatchObject({ state: "done" });
  expect(done?.state === "done" && done.copies).toHaveLength(1);
  expect(server.store.get(same.id).settings.folder?.path).toBe(server.store.get(space.id).settings.folder?.path);
});
