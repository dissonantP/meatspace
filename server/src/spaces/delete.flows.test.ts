import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSession, AgentSessionList, Space, SpaceDeletion, SpaceTree } from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { afterEach, expect, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import { AgentManager } from "../agents/manager";
import { Registry } from "../agents/registry";
import { fakeAgentCommand } from "../agents/testing/fake";
import { createApp } from "../app";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { Chain } from "../chain/chain";
import { InboxStore } from "../chain/inbox";
import { InstructionsStore } from "../instructions/store";
import { chatOnly } from "../machines/levels";
import { RoleStore } from "../roles/store";
import { HerdrCoreBackend } from "../terminals/herdr-core/backend";
import { SpaceAgents } from "./agent";
import { SpaceFolders } from "./folders";
import { SpaceStore } from "./store";
import { SpaceUpdates } from "./updates";

// QA flows for deleting a space (task 093, server side), through the HTTP API with the fake ACP
// agent as a real child process, and herdr-core pointed at a socket that isn't there.

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);

const stops: (() => unknown)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const stop of stops.splice(0)) await stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

function makeServer() {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-delete-flows-"));
  const projects = join(dir, "projects");
  const spacesRoot = join(dir, "spaces");
  mkdirSync(projects);
  const roles = new RoleStore(join(dir, "claude", "agents"), dir);
  const activity = new ActivityLog(dir);
  const agents = new AgentManager({
    registry: new Registry(dir),
    roles,
    roots: [projects, spacesRoot],
    command: fakeAgentCommand(dir),
    record: activity.record,
    history: (id) => activity.events(id),
  });
  stops.push(() => agents.close());
  const inbox = new InboxStore(dir);
  const store = new SpaceStore(dir, () => ({}));
  const folders = new SpaceFolders(store, {
    attachments: "/tmp/meatspace-test-attachments",
    root: () => spacesRoot,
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
  const app = createApp({
    auth,
    agents,
    roles,
    inbox,
    activity,
    instructions: new InstructionsStore(join(dir, "claude")),
    chain,
    spaces: { store, folders },
    spaceAgents,
    // herdr-core unreachable: nothing listens there.
    terminals: new HerdrCoreBackend(join(dir, "no-herdr-core.sock")),
  });
  const api = async (path: string, init: Omit<RequestInit, "body"> & { body?: unknown } = {}) =>
    app.request(`/api${path}`, {
      ...init,
      headers: { cookie, "content-type": "application/json", ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const create = async (name: string, parentId?: string, folder?: Record<string, unknown>) => {
    const res = await api("/spaces", { method: "POST", body: { name, parentId, settings: folder && { folder } } });
    expect(res.status).toBe(201);
    return Space.parse(await res.json());
  };
  const space = async (id: string) => Space.parse(await (await api(`/spaces/${id}`)).json());
  const folderOf = async (id: string) => (await space(id)).settings.folder?.path ?? "";
  const deletion = async (id: string) => {
    const { subspaces, files } = SpaceDeletion.parse(await (await api(`/spaces/${id}/deletion`)).json());
    return { subspaces: subspaces.length, files };
  };
  const remove = (id: string, query = "") => api(`/spaces/${id}${query}`, { method: "DELETE" });
  const prompt = (id: string, text: string) => api(`/spaces/${id}/agent/prompt`, { method: "POST", body: { text } });
  const sessions = async () => AgentSessionList.parse(await (await api("/agents/sessions")).json());
  const agentOf = async (id: string) => {
    const body = await (await api(`/spaces/${id}/agent`)).json();
    return body === null ? null : AgentSession.parse(body);
  };
  const until = (id: string, state: string) =>
    vi.waitFor(
      async () => {
        const a = await agentOf(id);
        if (a?.state !== state) throw new Error(`agent is ${a?.state}`);
        return a;
      },
      { timeout: 10_000, interval: 20 },
    );
  const writeDoc = (id: string, name: string) =>
    api(`/spaces/${id}/docs/${name}`, { method: "PUT", body: { text: "x" } });
  /** The sessions the (one, shared) agent process still has open, asked through a session that's alive. */
  const openInAdapter = async (spaceId: string, via: string) => {
    expect((await prompt(spaceId, "open")).status).toBe(202);
    return vi.waitFor(
      () => {
        const last = agents.lastMessage(via) ?? "";
        if (!last.startsWith("[")) throw new Error(`last reply: ${last}`);
        return JSON.parse(last) as string[];
      },
      { timeout: 10_000, interval: 20 },
    );
  };
  const names = async () => {
    const tree = SpaceTree.parse(await (await api("/spaces")).json());
    const all = (n: SpaceTree): string[] => [n.name, ...n.children.flatMap(all)];
    return all(tree);
  };
  return {
    agents,
    chain,
    projects,
    spacesRoot,
    api,
    create,
    folderOf,
    deletion,
    remove,
    prompt,
    sessions,
    until,
    writeDoc,
    openInAdapter,
    names,
  };
}

/** Holds AgentManager's `name` until released. */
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

test("deleting a space stops its agent and every subspace's (idle, mid-turn, still starting); others keep running", async () => {
  const s = makeServer();
  const top = await s.create("Top");
  const idle = await s.create("Idle", top.id);
  const busy = await s.create("Busy", idle.id);
  const starting = await s.create("Starting", top.id);
  const other = await s.create("Other");
  for (const sp of [top, idle, busy, other]) await s.prompt(sp.id, "hi");
  for (const sp of [top, idle, busy, other]) await s.until(sp.id, "idle");
  await s.prompt(busy.id, "wait");
  await s.until(busy.id, "running");
  const goneIds = (await s.sessions()).filter((a) => a.spaceId !== other.id).map((a) => a.id);
  expect(goneIds).toHaveLength(3);
  const otherId = (await s.sessions()).find((a) => a.spaceId === other.id)?.id ?? "";

  // One is listed but still starting when its space goes.
  const release = hold(s.agents, "startIn");
  const startPrompt = s.prompt(starting.id, "hi");
  const startingId = await vi.waitFor(
    () => {
      const a = s.agents.list().find((x) => x.spaceId === starting.id);
      if (!a) throw new Error("not listed yet");
      return a.id;
    },
    { timeout: 10_000, interval: 5 },
  );
  const deleted = s.remove(top.id);
  release();

  expect((await deleted).status).toBe(204);
  // The prompt that started it was taken before the space went.
  expect((await startPrompt).status).toBe(202);

  const listed = (await s.sessions()).map((a) => a.id);
  for (const id of [...goneIds, startingId]) expect(listed).not.toContain(id);
  expect(listed).toEqual([otherId]);
  expect(await s.names()).toEqual(["local", "Other"]);
  // The agent process no longer has their sessions open; Other's still works.
  const open = await s.openInAdapter(other.id, otherId);
  for (const id of [...goneIds, startingId]) expect(open).not.toContain(id);
  expect(open).toContain(otherId);
  expect((await s.api(`/spaces/${top.id}`)).status).toBe(404);
  expect((await s.api(`/spaces/${busy.id}/agent`)).status).toBe(404);
});

test("with herdr-core unreachable a delete is 204; Home can't be deleted; an unknown space is 404", async () => {
  const s = makeServer();
  const a = await s.create("A");
  expect((await s.remove(a.id)).status).toBe(204);
  expect((await s.remove("home")).status).toBe(409);
  expect((await s.remove("home", "?files=true")).status).toBe(409);
  expect(await s.names()).toEqual(["local"]);
  expect((await s.remove(a.id)).status).toBe(404);
  expect((await s.api(`/spaces/${a.id}/deletion`)).status).toBe(404);
});

test("what a delete takes: subspaces counted, files only when a folder Meatspace made has some", async () => {
  const s = makeServer();
  const auto = await s.create("Auto");
  expect(await s.deletion(auto.id)).toEqual({ subspaces: 0, files: false });
  const existingDir = join(s.projects, "existing");
  mkdirSync(existingDir);
  writeFileSync(join(existingDir, "keep.txt"), "keep");
  const existing = await s.create("Existing", undefined, { kind: "existing", path: existingDir });
  expect(await s.deletion(existing.id)).toEqual({ subspaces: 0, files: false });
  // Subspaces under an Auto space with no folder: counted, nothing to delete yet.
  const kid = await s.create("Kid", auto.id);
  await s.create("Grandkid", kid.id);
  await s.create("Kid2", auto.id);
  expect(await s.deletion(auto.id)).toEqual({ subspaces: 3, files: false });
  // A file in a made folder anywhere under it.
  await s.writeDoc(kid.id, "notes");
  expect(await s.deletion(auto.id)).toEqual({ subspaces: 3, files: true });
  expect(await s.deletion(kid.id)).toEqual({ subspaces: 1, files: true });
  // A full Existing folder under it doesn't count.
  const holder = await s.create("Holder");
  await s.create("Ex", holder.id, { kind: "existing", path: existingDir });
  expect(await s.deletion(holder.id)).toEqual({ subspaces: 1, files: false });
});

test("a plain delete leaves the folders; ?files=true removes the whole subtree's made folders, never an Existing one", async () => {
  const s = makeServer();
  const repo = join(s.projects, "repo");
  mkdirSync(repo);
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "commit", "--quiet", "--allow-empty", "-m", "first");
  const existingDir = join(s.projects, "existing");
  mkdirSync(existingDir);
  writeFileSync(join(existingDir, "keep.txt"), "keep");

  // Without ?files=true (and with anything but "true") everything stays on disk.
  for (const query of ["", "?files=false", "?files=1"]) {
    const kept = await s.create("Kept");
    await s.writeDoc(kept.id, "notes");
    const wt = await s.create("Kept wt", kept.id, { kind: "new-worktree", repo });
    const folders: [string, string] = [await s.folderOf(kept.id), await s.folderOf(wt.id)];
    // An unmerged commit keeps the worktree.
    writeFileSync(join(folders[1], `unmerged-${query.length}.txt`), "x");
    git(folders[1], "add", ".");
    git(folders[1], "commit", "--quiet", "-m", "unmerged");
    const res = await s.remove(kept.id, query);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      kept: [{ path: folders[1], reason: "its commits aren't on a remote or merged" }],
    });
    for (const f of folders) expect(existsSync(f)).toBe(true);
    expect(git(repo, "worktree", "list")).toContain(folders[1]);
  }
  const before = readdirSync(s.spacesRoot).sort();

  const top = await s.create("Top");
  await s.writeDoc(top.id, "plan");
  const newRepo = await s.create("New repo", top.id, { kind: "new-repo" });
  const worktree = await s.create("Worktree", newRepo.id, { kind: "new-worktree", repo });
  const ex = await s.create("Ex", worktree.id, { kind: "existing", path: existingDir });
  const underEx = await s.create("Under ex", ex.id);
  // Its agent makes an empty Auto folder; a busy agent in the worktree with an uncommitted file.
  await s.prompt(underEx.id, "hi");
  await s.until(underEx.id, "idle");
  await s.prompt(worktree.id, "wait");
  await s.until(worktree.id, "running");
  const wtPath = await s.folderOf(worktree.id);
  writeFileSync(join(wtPath, "dirty.txt"), "uncommitted");
  const branch = git(repo, "branch", "--list", "worktree").trim();
  expect(branch).toContain("worktree");
  const made = [top, newRepo, worktree, underEx].map((sp) => s.folderOf(sp.id));
  const madeFolders = await Promise.all(made);
  for (const f of madeFolders) expect(existsSync(f)).toBe(true);
  expect(await s.deletion(top.id)).toEqual({ subspaces: 4, files: true });

  expect((await s.remove(top.id, "?files=true")).status).toBe(204);
  for (const f of madeFolders) expect(existsSync(f)).toBe(false);
  expect(readdirSync(s.spacesRoot).sort()).toEqual(before);
  expect(readdirSync(existingDir)).toEqual(["keep.txt"]);
  expect(git(repo, "worktree", "list")).not.toContain(wtPath);
  expect(git(repo, "branch", "--list", "worktree")).toContain("worktree");
  expect(await s.sessions()).toEqual([]);
}, 20_000); // Several git repos and worktrees: slow when the whole suite runs at once.

test("DELETE on a session that's still loading waits for it, then ends it", async () => {
  const s = makeServer();
  const sp = await s.create("Sleeper");
  await s.prompt(sp.id, "hi");
  const { id } = await s.until(sp.id, "idle");
  expect((await s.api(`/agents/sessions/${id}/sleep`, { method: "POST" })).status).toBe(200);
  const release = hold(s.agents, "load");
  const woken = s.api(`/agents/sessions/${id}/wake`, { method: "POST" });
  await new Promise((r) => setTimeout(r, 50));
  let ended = false;
  const deleted = s.api(`/agents/sessions/${id}`, { method: "DELETE" }).then((r) => {
    ended = true;
    return r;
  });
  await new Promise((r) => setTimeout(r, 100));
  expect(ended).toBe(false);
  release();
  expect((await deleted).status).toBe(204);
  await woken;
  expect(await s.sessions()).toEqual([]);
});

/** What a delete kept: nothing on a 204. */
const keptOf = async (res: Response) => (res.status === 204 ? [] : ((await res.json()) as { kept: unknown[] }).kept);

test("deleting without ?files removes a worktree with nothing to lose, with its branch, and keeps the rest", async () => {
  const s = makeServer();
  const repo = join(s.projects, "repo");
  mkdirSync(repo);
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "commit", "--quiet", "--allow-empty", "-m", "first");
  const make = async (name: string) => {
    const sp = await s.create(name, undefined, { kind: "new-worktree", repo });
    return { sp, path: await s.folderOf(sp.id) };
  };
  const gone = async (path: string) => vi.waitFor(() => expect(existsSync(path)).toBe(false), { timeout: 10_000 });

  // Clean and at main: goes, with its branch.
  const clean = await make("Clean");
  expect(await keptOf(await s.remove(clean.sp.id))).toEqual([]);
  await gone(clean.path);
  expect(git(repo, "worktree", "list")).not.toContain(clean.path);
  // The branch goes after the folder.
  await vi.waitFor(() => expect(git(repo, "branch", "--list", "clean")).toBe(""), { timeout: 10_000 });

  // Uncommitted change to a tracked file: stays.
  writeFileSync(join(repo, "a.txt"), "a");
  git(repo, "add", "a.txt");
  git(repo, "commit", "--quiet", "-m", "a");
  const dirty = await make("Dirty");
  writeFileSync(join(dirty.path, "a.txt"), "changed");
  const res = await s.remove(dirty.sp.id);
  expect(await res.json()).toEqual({ kept: [{ path: dirty.path, reason: "it has uncommitted changes" }] });
  expect(existsSync(dirty.path)).toBe(true);
  expect(git(repo, "branch", "--list", "dirty")).toContain("dirty");

  // Untracked files don't count; a commit that's squash-merged into main (same content, different commit) doesn't either.
  const squashed = await make("Squashed");
  writeFileSync(join(squashed.path, "b.txt"), "b");
  writeFileSync(join(squashed.path, "untracked.txt"), "u");
  git(squashed.path, "add", "b.txt");
  git(squashed.path, "commit", "--quiet", "-m", "b");
  writeFileSync(join(repo, "b.txt"), "b");
  git(repo, "add", "b.txt");
  git(repo, "commit", "--quiet", "-m", "squash of b");
  expect(await keptOf(await s.remove(squashed.sp.id))).toEqual([]);
  await gone(squashed.path);
  expect(git(repo, "branch", "--list", "squashed")).toBe("");

  // Pushed to a remote: goes.
  const remote = join(s.projects, "remote.git");
  git(s.projects, "init", "--quiet", "--bare", remote);
  git(repo, "remote", "add", "origin", remote);
  const pushed = await make("Pushed");
  writeFileSync(join(pushed.path, "p.txt"), "p");
  git(pushed.path, "add", "p.txt");
  git(pushed.path, "commit", "--quiet", "-m", "only here");
  git(pushed.path, "push", "--quiet", "origin", "HEAD:refs/heads/pushed");
  git(repo, "fetch", "--quiet");
  expect(await keptOf(await s.remove(pushed.sp.id))).toEqual([]);
  await gone(pushed.path);

  // An empty Auto folder goes; one with files stays.
  const empty = await s.create("Empty", undefined, { kind: "auto" });
  const full = await s.create("Full", undefined, { kind: "auto" });
  await s.writeDoc(full.id, "notes");
  const [emptyPath, fullPath] = [await s.folderOf(empty.id), await s.folderOf(full.id)];
  expect(await keptOf(await s.remove(empty.id))).toEqual([]);
  expect(await keptOf(await s.remove(full.id))).toEqual([]);
  await gone(emptyPath);
  expect(existsSync(fullPath)).toBe(true);
}, 30_000);
