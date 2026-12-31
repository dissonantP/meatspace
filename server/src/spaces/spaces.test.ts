import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocFile, DocTree, HOME_SPACE_ID, Space, SpaceDeletion, SpaceNode, SpaceWithState } from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { afterEach, expect, test, vi } from "vitest";
import { resolveRemoteFolder } from "../agents/hosts";
import { NotFoundError as HostNotFoundError } from "../agents/manager";
import { FolderError, resolveWorkingFolder } from "../agents/registry";
import { makeTestAgents } from "../agents/testing/fake";
import { createApp } from "../app";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { until } from "../chain/testing/server";
import { commandWork } from "../hosts/work";
import { loadSettings } from "../settings";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { newSpaceSettings, SpaceDefaultsSetting } from "./defaults";
import { SpaceFolders } from "./folders";
import type { SpaceFiles } from "./space-files";
import { SpaceStore } from "./store";
import { makeTestSpaceAgents } from "./testing";
import { Wiki } from "./wiki";

afterEach(() => vi.restoreAllMocks());

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `meatspace-${name}-`));

/**
 * The server with its spaces root in `dir`, and folders on this machine allowed under it and
 * under `projects`. The host `far` is another machine, whose folders are allowed under /srv, and
 * the hosts in the config's settings.json are known too. The host `near` stands in for another machine whose
 * command prefix runs commands here, with its folders allowed under `nearRoot`; `far` has no prefix.
 */
function makeServer(dir = tmp("spaces"), projects = tmp("projects"), spacesRoot = "spaces", nearRoot = tmp("near")) {
  const testAgents = makeTestAgents();
  const spaceDefaults = new SpaceDefaultsSetting(dir);
  const store = new SpaceStore(dir, () => newSpaceSettings(spaceDefaults, testAgents.roles));
  const root = join(dir, spacesRoot);
  const resolveFolder = (path: string, host = "local") => {
    if (host === "far") return resolveRemoteFolder(path, ["/srv"]);
    if (host === "near") return resolveRemoteFolder(path, [nearRoot]);
    if (host !== "local") throw new FolderError(`no host ${host}`);
    return resolveWorkingFolder(path, [projects, root]);
  };
  const hosts = ["local", "far", "near", ...Object.keys(loadSettings(dir).hosts)];
  const checkHost = (host: string) => {
    if (!hosts.includes(host)) throw new HostNotFoundError(`no host ${host}`);
  };
  const near = commandWork(["sh", "-c"]);
  const remote = (host: string) => {
    if (host !== "near") throw new FolderError(`${host} has no command prefix`);
    return { work: near, root: nearRoot };
  };
  const folders = new SpaceFolders(store, {
    attachments: "/tmp/meatspace-test-attachments",
    root: () => root,
    resolveFolder,
    checkHost,
    remote,
  });
  const spaceAgents = makeTestSpaceAgents(testAgents, store, folders);
  const spaces = { store, folders };
  const app = createApp({
    auth,
    ...testAgents,
    spaces,
    spaceAgents,
    spaceDefaults,
    terminals: new FakeTerminalBackend(),
  });
  const api = (path: string, init: Omit<RequestInit, "body"> & { body?: unknown } = {}) =>
    app.request(`/api${path}`, {
      ...init,
      headers: { cookie, "content-type": "application/json", ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const call = (path: string, init?: Parameters<typeof api>[1]) => api(`/spaces${path}`, init);
  const defaults = (body?: unknown) =>
    api("/settings/space-defaults", body === undefined ? {} : { method: "PUT", body });
  const create = async (body: unknown) => {
    const res = await call("", { method: "POST", body });
    expect(res.status).toBe(201);
    return SpaceWithState.parse(await res.json());
  };
  const tree = async () => SpaceNode.parse(await (await call("")).json());
  return {
    app,
    api,
    call,
    defaults,
    create,
    tree,
    dir,
    root,
    projects,
    nearRoot,
    store,
    folders,
    roles: testAgents.roles,
  };
}

/** The tree as names, for comparing shapes. */
const shape = (n: SpaceNode): unknown => (n.children.length ? { [n.name]: n.children.map(shape) } : n.name);

test("needs a session cookie", async () => {
  expect((await makeServer().app.request("/api/spaces")).status).toBe(401);
});

/** What a space starts with when settings.json sets no defaults. */
const builtIn = {
  agentCli: "claude",
  permissionMode: "auto",
  hearAboutSubspaces: { mode: "with-next-message" },
};

test("a fresh store has only Home, with the defaults", async () => {
  const { call } = makeServer();
  expect(await (await call("")).json()).toEqual({
    id: HOME_SPACE_ID,
    name: "Home",
    settings: builtIn,
    state: "idle",
    newUpdates: false,
    children: [],
  });
  expect(await (await call(`/${HOME_SPACE_ID}`)).json()).toEqual({
    id: HOME_SPACE_ID,
    name: "Home",
    parentId: null,
    settings: builtIn,
    state: "idle",
    newUpdates: false,
  });
});

test("create with only a name goes under Home; settings given are kept over the defaults", async () => {
  const { create, tree, call } = makeServer();
  const a = await create({ name: "  Alpha " });
  expect(a).toMatchObject({ name: "Alpha", parentId: HOME_SPACE_ID, settings: builtIn });
  const settings = {
    folder: { kind: "existing", path: "/srv/alpha" },
    host: "far",
    role: "builder",
    agentCli: "claude",
    permissionMode: "auto",
    model: "sonnet",
    hearAboutSubspaces: { mode: "after-turns", turns: 5 },
    siteFolder: "site",
  };
  const b = await create({ name: "Beta", parentId: a.id, settings });
  expect(b.settings).toEqual(settings);
  expect(shape(await tree())).toEqual({ Home: [{ Alpha: ["Beta"] }] });
  expect(await (await call(`/${b.id}`)).json()).toEqual(b);

  expect((await call("", { method: "POST", body: {} })).status).toBe(400);
  expect((await call("", { method: "POST", body: { name: " " } })).status).toBe(400);
  expect((await call("", { method: "POST", body: { name: "X", parentId: "nope" } })).status).toBe(404);
  expect(
    (await call("", { method: "POST", body: { name: "X", settings: { hearAboutSubspaces: { mode: "after-turns" } } } }))
      .status,
  ).toBe(400);
  expect((await call("/nope")).status).toBe(404);
});

test("create and move place a space at an index among its siblings", async () => {
  const { create, tree, call } = makeServer();
  const a = await create({ name: "A" });
  await create({ name: "C" });
  await create({ name: "B", index: 1 });
  await create({ name: "First", index: 0 });
  expect(shape(await tree())).toEqual({ Home: ["First", "A", "B", "C"] });
  await call(`/${a.id}/move`, { method: "POST", body: { parentId: HOME_SPACE_ID } });
  expect(shape(await tree())).toEqual({ Home: ["First", "B", "C", "A"] });
  await call(`/${a.id}/move`, { method: "POST", body: { parentId: HOME_SPACE_ID, index: 0 } });
  expect(shape(await tree())).toEqual({ Home: ["A", "First", "B", "C"] });
});

test("the QA flow: rename, move under a sibling, never under its own child, delete with the subtree", async () => {
  const { create, tree, call } = makeServer();
  const a = await create({ name: "A" });
  const b = await create({ name: "B" });

  const renamed = await call(`/${a.id}`, { method: "PATCH", body: { name: "Apple" } });
  expect(await renamed.json()).toMatchObject({ id: a.id, name: "Apple" });
  expect((await call(`/${a.id}`, { method: "PATCH", body: { name: "" } })).status).toBe(400);

  const moved = await call(`/${a.id}/move`, { method: "POST", body: { parentId: b.id } });
  expect(await moved.json()).toMatchObject({ id: a.id, parentId: b.id });
  const child = await create({ name: "Child", parentId: a.id });
  expect(shape(await tree())).toEqual({ Home: [{ B: [{ Apple: ["Child"] }] }] });

  // Never under itself or anything under it.
  expect((await call(`/${b.id}/move`, { method: "POST", body: { parentId: child.id } })).status).toBe(409);
  expect((await call(`/${b.id}/move`, { method: "POST", body: { parentId: b.id } })).status).toBe(409);
  expect((await call(`/${b.id}/move`, { method: "POST", body: { parentId: "nope" } })).status).toBe(404);

  expect((await call(`/${b.id}`, { method: "DELETE" })).status).toBe(204);
  expect(shape(await tree())).toBe("Home");
  for (const id of [a.id, b.id, child.id]) expect((await call(`/${id}`)).status).toBe(404);
  expect((await call(`/${b.id}`, { method: "DELETE" })).status).toBe(404);
});

test("Home can be renamed but not moved or deleted", async () => {
  const { create, tree, call } = makeServer();
  const a = await create({ name: "A" });
  expect((await call(`/${HOME_SPACE_ID}/move`, { method: "POST", body: { parentId: a.id } })).status).toBe(409);
  expect((await call(`/${HOME_SPACE_ID}`, { method: "DELETE" })).status).toBe(409);
  expect((await call(`/${HOME_SPACE_ID}`, { method: "PATCH", body: { name: "Root" } })).status).toBe(200);
  expect(shape(await tree())).toEqual({ Root: ["A"] });
});

test("the store survives a restart, in an owner-only file", async () => {
  const first = makeServer();
  const a = await first.create({ name: "A" });
  await first.create({ name: "B", parentId: a.id });
  expect(statSync(join(first.dir, "spaces.json")).mode & 0o777).toBe(0o600);
  const again = makeServer(first.dir);
  expect(await again.tree()).toEqual(await first.tree());
});

test("the QA flow (084): a config with old items starts with only Home, keeps a new space over a restart, and leaves the items alone", async () => {
  const dir = tmp("old-items");
  const item = join(dir, "items", "alpha");
  mkdirSync(join(item, "beta"), { recursive: true });
  const old = {
    [join(item, "item.md")]: "---\nid: alpha\ntitle: Alpha\nmanager: old-sess\n---\n",
    [join(item, "notes.md")]: "# Notes\n",
    [join(item, "beta", "item.md")]: "---\nid: beta\ntitle: Beta\n---\n",
  };
  for (const [path, text] of Object.entries(old)) writeFileSync(path, text);

  const first = makeServer(dir);
  expect(shape(await first.tree())).toEqual("Home");
  await first.create({ name: "Fresh" });
  const again = makeServer(dir);
  expect(shape(await again.tree())).toEqual({ Home: ["Fresh"] });
  for (const [path, text] of Object.entries(old)) expect(readFileSync(path, "utf8")).toBe(text);
});

const writeDoc = (call: ReturnType<typeof makeServer>["call"], id: string, name: string, text: string) =>
  call(`/${id}/docs/${name.split("/").map(encodeURIComponent).join("/")}`, { method: "PUT", body: { text } });

test("an Auto space has no folder until a doc is added; then a flat one named after it, which never moves", async () => {
  const { create, call, root } = makeServer();
  const parent = await create({ name: "Parent" });
  const a = await create({ name: "The Builder!", parentId: parent.id });
  expect(a.settings).toEqual(builtIn);
  expect(await (await call(`/${a.id}/docs`)).json()).toEqual([]);
  expect(existsSync(root)).toBe(false);

  expect((await writeDoc(call, a.id, "notes/plan", "# Plan")).status).toBe(200);
  const [made] = readdirSync(root);
  expect(made).toMatch(/^the-builder-[0-9a-f]{4}$/);
  const path = join(root, made as string);
  expect(readFileSync(join(path, "notes/plan.md"), "utf8")).toBe("# Plan");
  expect(Space.parse(await (await call(`/${a.id}`)).json()).settings).toEqual({
    ...builtIn,
    folder: { kind: "auto", path },
  });
  expect(await (await call(`/${a.id}/docs`)).json()).toEqual(["notes/plan"]);

  // Renaming and re-parenting keep the folder.
  await call(`/${a.id}`, { method: "PATCH", body: { name: "Renamed" } });
  await call(`/${a.id}/move`, { method: "POST", body: { parentId: HOME_SPACE_ID } });
  expect(Space.parse(await (await call(`/${a.id}`)).json()).settings.folder).toEqual({ kind: "auto", path });
  await writeDoc(call, a.id, "second", "");
  expect(readdirSync(root)).toEqual([made]);
  expect(await (await call(`/${a.id}/docs`)).json()).toEqual(["notes/plan", "second"]);

  // Another space with the same name gets its own folder.
  const b = await create({ name: "The Builder!" });
  await writeDoc(call, b.id, "x", "");
  expect(readdirSync(root)).toHaveLength(2);
});

test("an Auto folder still works after the spaces root changes", async () => {
  const first = makeServer();
  const a = await first.create({ name: "A" });
  await writeDoc(first.call, a.id, "kept", "");
  const again = makeServer(first.dir, first.projects, "elsewhere");
  expect(await (await again.call(`/${a.id}/docs`)).json()).toEqual(["kept"]);

  // Not once something else is swapped in for it.
  const path = Space.parse(await (await again.call(`/${a.id}`)).json()).settings.folder?.path as string;
  rmSync(path, { recursive: true });
  symlinkSync(tmp("outside"), path);
  expect((await again.call(`/${a.id}/docs`)).status).toBe(400);
  expect((await writeDoc(again.call, a.id, "x", "")).status).toBe(400);
});

test("the folder is made when the agent starts, too", async () => {
  const { create, folders, call } = makeServer();
  const a = await create({ name: "Agent" });
  const path = folders.ensure(a.id);
  expect(statSync(path).isDirectory()).toBe(true);
  expect(folders.ensure(a.id)).toBe(path);
  expect(Space.parse(await (await call(`/${a.id}`)).json()).settings.folder).toEqual({ kind: "auto", path });
});

test("an Existing folder's markdown files are the space's docs; folders off the host's roots are refused", async () => {
  const { create, call, projects } = makeServer();
  const repo = join(projects, "repo");
  mkdirSync(join(repo, "docs"), { recursive: true });
  mkdirSync(join(repo, ".git"));
  mkdirSync(join(repo, "node_modules/dep"), { recursive: true });
  for (const f of ["README.md", "docs/design.md", "src.ts", ".git/HEAD.md", "node_modules/dep/README.md"])
    writeFileSync(join(repo, f), "x");
  symlinkSync("/etc", join(repo, "etc"));

  const a = await create({ name: "Repo", settings: { folder: { kind: "existing", path: `${repo}/docs/..` } } });
  expect(a.settings.folder).toEqual({ kind: "existing", path: repo });
  expect(await (await call(`/${a.id}/docs`)).json()).toEqual(["docs/design", "README"]);
  expect((await writeDoc(call, a.id, "docs/new", "hi")).status).toBe(200);
  expect(readFileSync(join(repo, "docs/new.md"), "utf8")).toBe("hi");

  // Through a symlink out of the folder (making nothing there), or onto a symlinked file or a FIFO.
  const outside = tmp("outside");
  symlinkSync(outside, join(repo, "out"));
  expect((await writeDoc(call, a.id, "out/new/deeper/doc", "x")).status).toBe(400);
  expect(readdirSync(outside)).toEqual([]);
  expect((await writeDoc(call, a.id, "etc/evil", "x")).status).toBe(400);
  execFileSync("mkfifo", [join(repo, "pipe.md")]);
  expect((await writeDoc(call, a.id, "pipe", "x")).status).toBe(400);
  // A symlink that is the file itself is written through, in place; a dangling one is refused.
  writeFileSync(join(outside, "host.txt"), "old");
  symlinkSync(join(outside, "host.txt"), join(repo, "host.md"));
  expect((await writeDoc(call, a.id, "host", "x")).status).toBe(200);
  expect(readFileSync(join(outside, "host.txt"), "utf8")).toBe("x");
  expect(lstatSync(join(repo, "host.md")).isSymbolicLink()).toBe(true);
  symlinkSync(join(outside, "none.txt"), join(repo, "dangling.md"));
  expect((await writeDoc(call, a.id, "dangling", "x")).status).toBe(400);
  rmSync(join(outside, "host.txt"));
  expect((await call(`/${a.id}/docs/%2E%2E%2Fout`, { method: "PUT", body: { text: "x" } })).status).toBe(400);

  const refused = async (settings: unknown) =>
    expect((await call("", { method: "POST", body: { name: "X", settings } })).status).toBe(400);
  await refused({ folder: { kind: "existing", path: tmpdir() } });
  await refused({ folder: { kind: "existing", path: `${repo}/../..` } });
  await refused({ folder: { kind: "existing", path: join(repo, "etc") } });
  await refused({ folder: { kind: "existing", path: join(projects, "missing") } });
  await refused({ folder: { kind: "existing", path: "relative" } });
  await refused({ folder: { kind: "existing", path: "/srv/a" }, host: "nowhere" });
  // An Auto folder's path is Meatspace's to choose.
  await refused({ folder: { kind: "auto", path: repo } });
  const auto = await call("", { method: "POST", body: { name: "X", settings: { folder: { kind: "auto" } } } });
  expect(Space.parse(await auto.json()).settings).toEqual({
    ...builtIn,
    folder: { kind: "auto", path: expect.any(String) },
  });
});

test("a space on another host has its Files there, reached through the host's command prefix", async () => {
  const { create, call, nearRoot } = makeServer();
  const folder = join(nearRoot, "proj");
  mkdirSync(folder);
  const space = await create({ name: "Near", settings: { host: "near", folder: { kind: "existing", path: folder } } });
  expect((await writeDoc(call, space.id, "notes/plan", "# Plan")).status).toBe(200);
  expect(readFileSync(join(folder, "notes/plan.md"), "utf8")).toBe("# Plan");
  expect(await (await call(`/${space.id}/doc-tree`)).json()).toEqual({ docs: ["notes/plan"], folders: ["notes"] });
  expect(await (await call(`/${space.id}/docs/notes/plan`)).json()).toMatchObject({ text: "# Plan" });
  expect(await (await call(`/${space.id}/files`)).json()).toEqual([{ name: "notes", folder: true }]);
  expect(await (await call(`/${space.id}/file/notes/plan.md`)).text()).toBe("# Plan");
  const moved = await call(`/${space.id}/move-doc`, { method: "POST", body: { from: "notes/plan", to: "plan" } });
  expect(moved.status).toBe(204);
  expect(await (await call(`/${space.id}/docs`)).json()).toEqual(["plan"]);
  expect((await call(`/${space.id}/docs/nope`)).status).toBe(404);
});

test("links reach docs on another host: the index, backlinks, and a move there rewriting links to it", async () => {
  const { create, call, nearRoot, projects } = makeServer();
  const folder = join(nearRoot, "proj");
  mkdirSync(folder);
  const near = await create({ name: "Near", settings: { host: "near", folder: { kind: "existing", path: folder } } });
  const here = await create({ name: "Here", settings: { folder: { kind: "existing", path: projects } } });
  await writeDoc(call, near.id, "plan", "# Plan");
  await writeDoc(call, near.id, "notes", "See [[plan]].");
  await writeDoc(call, here.id, "todo", "Read [[Near:plan]].");
  const index = (await (await call("/doc-index")).json()) as { id: string; docs: string[] }[];
  expect(index.find((s) => s.id === near.id)?.docs).toEqual(["notes", "plan"]);
  const from = await (await call(`/${near.id}/linked-from/plan`)).json();
  expect(from).toEqual([
    { space: near.id, spacePath: "Near", doc: "notes" },
    { space: here.id, spacePath: "Here", doc: "todo" },
  ]);
  const moved = await call(`/${near.id}/move-doc`, { method: "POST", body: { from: "plan", to: "done/finished" } });
  expect(moved.status, await moved.text()).toBe(204);
  expect(readFileSync(join(folder, "notes.md"), "utf8")).toBe("See [[done/finished]].");
  expect(readFileSync(join(projects, "todo.md"), "utf8")).toBe("Read [[Near:done/finished]].");
});

test("the doc index leaves out a space whose docs can't be read, whatever the failure", async () => {
  const { create, call, projects, folders } = makeServer();
  const here = await create({ name: "Here", settings: { folder: { kind: "existing", path: projects } } });
  const bad = await create({ name: "Bad", settings: { folder: { kind: "auto" } } });
  await writeDoc(call, here.id, "plan", "# Plan");
  await writeDoc(call, bad.id, "notes", "x");
  const filesOf = folders.files.bind(folders);
  vi.spyOn(folders, "files").mockImplementation((id) => {
    const files = filesOf(id);
    return id === bad.id && files ? { ...files, docTree: () => Promise.reject(new Error("find failed")) } : files;
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const res = await call("/doc-index");
  expect(res.status).toBe(200);
  const index = (await res.json()) as { id: string; docs: string[] }[];
  expect(index.find((s) => s.id === here.id)?.docs).toEqual(["plan"]);
  expect(index.some((s) => s.id === bad.id)).toBe(false);
});

test("a move while another host's space drops out leaves links to that space as they are", async () => {
  const { create, call, nearRoot, projects, store, folders } = makeServer();
  const folder = join(nearRoot, "proj");
  mkdirSync(folder);
  const near = await create({ name: "Near", settings: { host: "near", folder: { kind: "existing", path: folder } } });
  const here = await create({ name: "Here", settings: { folder: { kind: "existing", path: projects } } });
  await writeDoc(call, near.id, "plan", "# Plan");
  await writeDoc(call, here.id, "todo", "Read [[Near:plan]] and [[old]].");
  await writeDoc(call, here.id, "old", "x");
  await new Wiki(store, folders).keepLinks(
    () => {
      renameSync(folder, `${folder}-gone`);
      renameSync(join(projects, "old.md"), join(projects, "new.md"));
    },
    (s, doc) => (s === here.id && doc === "old" ? "new" : undefined),
  );
  expect(readFileSync(join(projects, "todo.md"), "utf8")).toBe("Read [[Near:plan]] and [[new]].");
});

test("a doc changed while a move runs has its links found again, so it isn't garbled", async () => {
  const { create, call, projects, store, folders } = makeServer();
  const here = await create({ name: "Here", settings: { folder: { kind: "existing", path: projects } } });
  await writeDoc(call, here.id, "todo", "Read [[old]].");
  await writeDoc(call, here.id, "old", "x");
  await new Wiki(store, folders).keepLinks(
    () => {
      renameSync(join(projects, "old.md"), join(projects, "new.md"));
      // Edited meanwhile (or rewritten by another move): the link isn't where it was listed.
      writeFileSync(join(projects, "todo.md"), "First, read [[old]] and [[elsewhere]].");
    },
    (s, doc) => (s === here.id && doc === "old" ? "new" : undefined),
  );
  expect(readFileSync(join(projects, "todo.md"), "utf8")).toBe("First, read [[new]] and [[elsewhere]].");
});

test("folders on other hosts are checked by path; one with no command prefix can't be reached", async () => {
  const { create, call } = makeServer();
  const a = await create({ name: "Far", settings: { host: "far", folder: { kind: "existing", path: "/srv/x/" } } });
  expect(a.settings.folder).toEqual({ kind: "existing", path: "/srv/x" });
  expect((await call(`/${a.id}/docs`)).status).toBe(400);
  const b = await create({ name: "Far auto", settings: { host: "far" } });
  expect(await (await call(`/${b.id}/docs`)).json()).toEqual([]);
  expect((await writeDoc(call, b.id, "x", "")).status).toBe(400);
  expect(
    (
      await call("", {
        method: "POST",
        body: { name: "X", settings: { host: "far", folder: { kind: "existing", path: "/etc" } } },
      })
    ).status,
  ).toBe(400);
});

test("the QA flow: a space with a host that isn't configured is refused, whatever its folder", async () => {
  const { create, call, projects } = makeServer();
  for (const folder of [undefined, { kind: "auto" }, { kind: "existing", path: projects }]) {
    const res = await call("", { method: "POST", body: { name: "X", settings: { host: "nope", folder } } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "no host nope" });
  }
  expect((await create({ name: "Far", settings: { host: "far", folder: { kind: "auto" } } })).settings.host).toBe(
    "far",
  );
  expect((await create({ name: "Here", settings: { host: "local", folder: { kind: "auto" } } })).settings.host).toBe(
    "local",
  );
});

test("the QA flow: a new space gets every default and its parent's host; a changed default affects new spaces only", async () => {
  const dir = tmp("spaces");
  const pi = { command: ["ssh", "-T", "pi"], roots: ["/home"] };
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ hosts: { pi, sprite: pi } }));
  const { create, defaults, roles, call, api } = makeServer(dir);
  expect(await (await defaults()).json()).toEqual(builtIn);
  for (const id of ["builder", "qa"]) roles.create({ id, name: id, description: "", prompt: "" });
  const setDefaultRole = (id: string) => api(`/roles/${id}/default`, { method: "PUT" });

  const set = {
    agentCli: "claude",
    permissionMode: "plan",
    model: "sonnet",
    hearAboutSubspaces: { mode: "never" },
  };
  expect(await (await defaults(set)).json()).toEqual(set);
  expect((await setDefaultRole("builder")).status).toBe(204);
  const parent = await create({ name: "Parent", settings: { host: "pi" } });
  const first = await create({ name: "First", parentId: parent.id });
  expect(first.settings).toEqual({ ...set, role: "builder", host: "pi" });
  // Under Home, which is on this machine: no host is set.
  expect((await create({ name: "Top" })).settings).toEqual({ ...set, role: "builder" });

  expect((await setDefaultRole("qa")).status).toBe(204);
  const second = await create({ name: "Second", parentId: parent.id });
  expect(second.settings.role).toBe("qa");
  expect(Space.parse(await (await call(`/${first.id}`)).json()).settings.role).toBe("builder");
  // Kept in settings.json.
  expect(await (await makeServer(dir).defaults()).json()).toEqual(set);
});

test("a default role whose file is gone or broken isn't copied in", async () => {
  const { create, roles, api } = makeServer();
  roles.create({ id: "gone", name: "gone", description: "", prompt: "" });
  expect((await api("/roles/gone/default", { method: "PUT" })).status).toBe(204);
  rmSync(join(roles.dir, "gone.md"));
  expect((await create({ name: "A" })).settings.role).toBeUndefined();
  roles.create({ id: "broken", name: "broken", description: "", prompt: "" });
  expect((await api("/roles/broken/default", { method: "PUT" })).status).toBe(204);
  writeFileSync(join(roles.dir, "broken.md"), "---\nname: [broken\n---\n");
  expect((await create({ name: "B" })).settings.role).toBeUndefined();
});

test("an Existing folder is checked on the host the space inherits", async () => {
  const { create, call, projects } = makeServer();
  const far = await create({ name: "Far", settings: { host: "far" } });
  expect(
    (await create({ name: "Srv", parentId: far.id, settings: { folder: { kind: "existing", path: "/srv/x" } } }))
      .settings.host,
  ).toBe("far");
  const local = { name: "Local", parentId: far.id, settings: { folder: { kind: "existing", path: projects } } };
  expect((await call("", { method: "POST", body: local })).status).toBe(400);
});

test("the default model can be unset and the rest can't; there's no default host", async () => {
  const { create, defaults } = makeServer();
  const set = { ...builtIn, model: "sonnet" };
  expect((await defaults(set)).status).toBe(200);
  expect(await (await defaults(builtIn)).json()).toEqual(builtIn);
  expect((await create({ name: "Bare" })).settings).toEqual(builtIn);
  expect(await (await defaults({ ...builtIn, host: "far" })).json()).toEqual(builtIn);
  expect((await defaults({ ...set, permissionMode: undefined })).status).toBe(400);
  expect(await (await defaults()).json()).toEqual(builtIn);
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

/** A repo under `projects` with one commit on `main`, then another on a `side` branch it's left on. */
function makeRepo(projects: string, name = "repo") {
  const repo = join(projects, name);
  mkdirSync(repo);
  git(repo, "init", "--quiet", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# Repo");
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "first");
  git(repo, "checkout", "--quiet", "-b", "side");
  git(repo, "commit", "--quiet", "--allow-empty", "-m", "side");
  return repo;
}

test("a New git repo space gets its flat folder right away, with git init run in it", async () => {
  const { create, call, root } = makeServer();
  const a = await create({ name: "New Thing", settings: { folder: { kind: "new-repo" } } });
  const [made] = readdirSync(root);
  expect(made).toMatch(/^new-thing-[0-9a-f]{4}$/);
  const path = join(root, made as string);
  expect(a.settings.folder).toEqual({ kind: "new-repo", path });
  expect(git(path, "rev-parse", "--show-toplevel")).toBe(path);
  expect(git(path, "remote")).toBe("");
  await writeDoc(call, a.id, "plan", "x");
  expect(await (await call(`/${a.id}/docs`)).json()).toEqual(["plan"]);
});

test("a New worktree space is a worktree in the flat root, on a branch named after the space, cut from main", async () => {
  const { create, call, root, projects, tree } = makeServer();
  const repo = makeRepo(projects);
  const a = await create({ name: "Builder", settings: { folder: { kind: "new-worktree", repo: `${repo}/` } } });
  const [made] = readdirSync(root);
  const path = join(root, made as string);
  expect(a.settings.folder).toEqual({ kind: "new-worktree", path, repo, branch: "builder" });
  expect(git(path, "branch", "--show-current")).toBe("builder");
  expect(git(path, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "main"));
  expect(git(repo, "branch", "--show-current")).toBe("side");
  expect(await (await call(`/${a.id}/docs`)).json()).toEqual(["README"]);

  // A branch with the space's name as a folder of branches takes it too.
  git(repo, "branch", "fix/login", "main");
  const fix = await create({ name: "Fix", settings: { folder: { kind: "new-worktree", repo } } });
  expect((fix.settings.folder as { branch: string }).branch).toMatch(/^fix-[0-9a-f]{4}$/);

  // A second space whose name makes the same branch can't have it, so it gets its folder's name.
  const b = await create({ name: "builder", settings: { folder: { kind: "new-worktree", repo } } });
  const folder = b.settings.folder as { path: string; branch: string };
  expect(folder.branch).toBe(folder.path.split("/").pop());
  expect(git(folder.path, "branch", "--show-current")).toBe(folder.branch);

  // Not a repo's top folder, outside the host's roots, on another host: refused, and nothing is left.
  const before = await tree();
  const refused = async (folder: unknown, host?: string) =>
    (await call("", { method: "POST", body: { name: "No", settings: { host, folder } } })).status;
  mkdirSync(join(projects, "plain"));
  mkdirSync(join(repo, "sub"));
  expect(await refused({ kind: "new-worktree", repo: join(projects, "plain") })).toBe(400);
  expect(await refused({ kind: "new-worktree", repo: join(repo, "sub") })).toBe(400);
  expect(await refused({ kind: "new-worktree", repo: tmp("outside") })).toBe(400);
  expect(await refused({ kind: "new-worktree", repo: "/srv/repo" }, "far")).toBe(400);
  expect(await refused({ kind: "new-repo" }, "far")).toBe(400);
  expect(await refused({ kind: "new-repo", path: root })).toBe(400);
  expect(await tree()).toEqual(before);
  expect(readdirSync(root)).toHaveLength(3);
});

test("on another host, New git repo and New worktree are made in its first folder through its command prefix", async () => {
  const { create, nearRoot } = makeServer();
  const a = await create({ name: "Far Thing", settings: { host: "near", folder: { kind: "new-repo" } } });
  const path = a.settings.folder?.path as string;
  expect(path).toMatch(new RegExp(`^${nearRoot}/far-thing-\\w{6}$`));
  expect(statSync(path).mode & 0o777).toBe(0o700);
  expect(git(path, "rev-parse", "--show-toplevel")).toBe(realpathSync(path));

  const repo = makeRepo(nearRoot);
  const b = await create({ name: "Builder", settings: { host: "near", folder: { kind: "new-worktree", repo } } });
  const folder = b.settings.folder as { path: string; repo: string; branch: string };
  expect(folder).toMatchObject({ kind: "new-worktree", repo, branch: "builder" });
  expect(folder.path.startsWith(`${nearRoot}/builder-`)).toBe(true);
  expect(git(folder.path, "branch", "--show-current")).toBe("builder");
  expect(git(folder.path, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "main"));
});

test("deleting spaces on another host with their files removes their folders and worktree there", async () => {
  const { create, call, nearRoot } = makeServer();
  const repo = makeRepo(nearRoot);
  const top = await create({ name: "Top", settings: { host: "near", folder: { kind: "new-repo" } } });
  const wt = await create({ name: "Wt", parentId: top.id, settings: { folder: { kind: "new-worktree", repo } } });
  const [topPath, wtPath] = [top, wt].map((s) => s.settings.folder?.path as string) as [string, string];
  writeFileSync(join(wtPath, "dirty.txt"), "uncommitted");
  expect(await (await call(`/${top.id}/deletion`)).json()).toMatchObject({
    subspaces: [expect.anything()],
    files: true,
  });

  expect((await call(`/${top.id}?files=true`, { method: "DELETE" })).status).toBe(204);
  for (const path of [topPath, wtPath]) expect(existsSync(path)).toBe(false);
  expect(git(repo, "worktree", "list")).not.toContain(wtPath);
  expect(git(repo, "branch", "--list", "wt")).toContain("wt");
  expect(readdirSync(nearRoot)).toEqual(["repo"]);
});

test("on another host, a failed worktree leaves no folder, and a host without a prefix is refused", async () => {
  const { call, nearRoot, tree } = makeServer();
  const repo = makeRepo(nearRoot);
  writeFileSync(join(repo, ".git/hooks/post-checkout"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const before = await tree();
  const post = (host: string, folder: unknown) =>
    call("", { method: "POST", body: { name: "Builder", settings: { host, folder } } });
  expect((await post("near", { kind: "new-worktree", repo })).status).toBe(500);
  expect(readdirSync(nearRoot)).toEqual(["repo"]);
  expect((await post("far", { kind: "new-repo" })).status).toBe(400);
  expect(await tree()).toEqual(before);
});

test("a repo with no main branch is refused; one whose origin names another uses that", async () => {
  const { create, call, projects } = makeServer();
  const repo = makeRepo(projects);
  git(repo, "branch", "-m", "main", "trunk");
  const res = await call("", {
    method: "POST",
    body: { name: "X", settings: { folder: { kind: "new-worktree", repo } } },
  });
  expect(res.status).toBe(400);
  git(repo, "update-ref", "refs/remotes/origin/trunk", "trunk");
  git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  const a = await create({ name: "X", settings: { folder: { kind: "new-worktree", repo } } });
  expect(git(a.settings.folder?.path as string, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "trunk"));
});

test("if git fails, or the parent is missing, no space or folder is left", async () => {
  const { call, projects, root, tree } = makeServer();
  const repo = makeRepo(projects);
  const before = await tree();
  // A post-checkout hook that fails makes git fail.
  writeFileSync(join(repo, ".git/hooks/post-checkout"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const res = await call("", {
    method: "POST",
    body: { name: "Builder", settings: { folder: { kind: "new-worktree", repo } } },
  });
  expect(res.status).toBe(500);
  expect(await tree()).toEqual(before);
  expect(readdirSync(root)).toEqual([]);
  expect(git(repo, "branch", "--list", "builder")).toBe("");
  expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
  // Nor under a parent there's no such one of.
  const orphan = { name: "Orphan", parentId: "nope", settings: { folder: { kind: "new-worktree", repo } } };
  expect((await call("", { method: "POST", body: orphan })).status).toBe(404);
  expect(readdirSync(root)).toEqual([]);
  expect(git(repo, "branch", "--list", "orphan")).toBe("");
});

test("what deleting takes: which subspaces, and whether any folder Meatspace made has files", async () => {
  const { create, call, projects } = makeServer();
  const deletion = async (id: string) => SpaceDeletion.parse(await (await call(`/${id}/deletion`)).json());
  const none = { subspaces: [] };
  const empty = await create({ name: "Empty" });
  expect(await deletion(empty.id)).toEqual({ ...none, files: false });
  // A folder made but with nothing in it has no files to delete.
  await writeDoc(call, empty.id, "plan", "x");
  const folder = Space.parse(await (await call(`/${empty.id}`)).json()).settings.folder?.path ?? "";
  rmSync(join(folder, "plan.md"));
  expect(await deletion(empty.id)).toEqual({ ...none, files: false });
  // Its empty folder still goes when files are deleted.
  expect((await call(`/${empty.id}?files=true`, { method: "DELETE" })).status).toBe(204);
  expect(existsSync(folder)).toBe(false);

  const top = await create({ name: "Top" });
  const sub = await create({ name: "Sub", parentId: top.id });
  const subsub = await create({ name: "Subsub", parentId: sub.id });
  const both = [
    { id: sub.id, name: "Sub" },
    { id: subsub.id, name: "Subsub" },
  ];
  expect(await deletion(top.id)).toEqual({ subspaces: both, files: false });
  await writeDoc(call, sub.id, "plan", "x");
  expect(await deletion(top.id)).toEqual({ subspaces: both, files: true });

  // An Existing folder is never deleted, however full.
  const repo = makeRepo(projects);
  const existing = await create({ name: "Repo", settings: { folder: { kind: "existing", path: repo } } });
  expect(await deletion(existing.id)).toEqual({ ...none, files: false });
  expect((await call(`/${existing.id}?files=true`, { method: "DELETE" })).status).toBe(204);
  expect(existsSync(join(repo, "README.md"))).toBe(true);

  expect((await call("/nope/deletion")).status).toBe(404);
});

test("files go only when asked: kept by a plain delete, removed with ?files=true for the whole subtree", async () => {
  const { create, call, root } = makeServer();
  const folderOf = async (id: string) => Space.parse(await (await call(`/${id}`)).json()).settings.folder?.path ?? "";
  const kept = await create({ name: "Kept" });
  await writeDoc(call, kept.id, "plan", "x");
  const keptFolder = await folderOf(kept.id);
  expect((await call(`/${kept.id}`, { method: "DELETE" })).status).toBe(204);
  expect(existsSync(join(keptFolder, "plan.md"))).toBe(true);

  const top = await create({ name: "Top", settings: { folder: { kind: "new-repo" } } });
  const subs = [await create({ name: "A", parentId: top.id }), await create({ name: "B", parentId: top.id })];
  for (const s of subs) await writeDoc(call, s.id, "notes", "x");
  const gone = await Promise.all([top, ...subs].map((s) => folderOf(s.id)));
  expect((await call(`/${top.id}?files=true`, { method: "DELETE" })).status).toBe(204);
  for (const f of gone) expect(existsSync(f)).toBe(false);
  expect(readdirSync(root)).toEqual([keptFolder.split("/").pop()]);
});

test("deleting a New worktree space's files takes the worktree out of its repo; its branch stays", async () => {
  const { create, call, projects } = makeServer();
  const repo = makeRepo(projects);
  const a = await create({ name: "Builder", settings: { folder: { kind: "new-worktree", repo } } });
  const path = a.settings.folder?.path ?? "";
  expect(git(repo, "worktree", "list")).toContain(path);
  expect((await call(`/${a.id}?files=true`, { method: "DELETE" })).status).toBe(204);
  expect(existsSync(path)).toBe(false);
  expect(git(repo, "worktree", "list")).not.toContain(path);
  expect(git(repo, "branch", "--list", "builder")).toContain("builder");
});

test("a doc is read with its version, and a save with an older one is refused", async () => {
  const { create, call } = makeServer();
  const a = await create({ name: "Docs" });
  expect((await call(`/${a.id}/docs/plan`)).status).toBe(404);
  const made = await call(`/${a.id}/docs/plan`, {
    method: "PUT",
    body: { text: "one" },
    headers: { "if-match": "absent" },
  });
  expect(made.status).toBe(200);
  const first = DocFile.parse(await made.json());
  expect(made.headers.get("etag")).toBe(`"${first.version}"`);
  expect(DocFile.parse(await (await call(`/${a.id}/docs/plan`)).json())).toEqual(first);

  const save = (text: string, version: string) =>
    call(`/${a.id}/docs/plan`, { method: "PUT", body: { text }, headers: { "if-match": version } });
  const second = DocFile.parse(await (await save("two", first.version)).json());
  expect((await save("lost", first.version)).status).toBe(412);
  expect((await save("again", "absent")).status).toBe(412);
  expect(DocFile.parse(await (await call(`/${a.id}/docs/plan`)).json()).text).toBe("two");
  expect((await save("three", second.version)).status).toBe(200);
});

test("docs and folders are made, moved and deleted through the API", async () => {
  const { create, call } = makeServer();
  const a = await create({ name: "Docs" });
  const tree = async () => DocTree.parse(await (await call(`/${a.id}/doc-tree`)).json());
  expect(await tree()).toEqual({ docs: [], folders: [] });
  expect((await call(`/${a.id}/doc-folders`, { method: "POST", body: { name: "notes" } })).status).toBe(201);
  expect((await call(`/${a.id}/doc-folders`, { method: "POST", body: { name: "notes" } })).status).toBe(409);
  await writeDoc(call, a.id, "notes/plan", "x");
  await writeDoc(call, a.id, "top", "y");
  expect(await tree()).toEqual({ docs: ["notes/plan", "top"], folders: ["notes"] });

  const move = (kind: string, from: string, to: string) =>
    call(`/${a.id}/move-${kind}`, { method: "POST", body: { from, to } });
  expect((await move("doc", "top", "notes/plan")).status).toBe(409);
  expect((await move("doc", "gone", "x")).status).toBe(404);
  expect((await move("doc", "top", "notes/top")).status).toBe(204);
  expect((await move("doc-folder", "notes", "notes/inner")).status).toBe(400);
  expect((await move("doc-folder", "notes", "archive/notes")).status).toBe(204);
  expect(await tree()).toEqual({
    docs: ["archive/notes/plan", "archive/notes/top"],
    folders: ["archive", "archive/notes"],
  });

  expect(await (await call(`/${a.id}/doc-folders/archive`)).json()).toEqual({ docs: 2, files: 2 });
  expect((await call(`/${a.id}/docs/archive/notes/top`, { method: "DELETE" })).status).toBe(204);
  expect((await call(`/${a.id}/doc-folders/archive`, { method: "DELETE" })).status).toBe(204);
  expect(await tree()).toEqual({ docs: [], folders: [] });
  expect((await call(`/${a.id}/doc-folders/archive`, { method: "DELETE" })).status).toBe(404);
});

test("nothing is reached through a symlink or outside the space's folder", async () => {
  const { create, call, projects } = makeServer();
  const repo = join(projects, "repo");
  const outside = tmp("outside");
  mkdirSync(join(outside, "inner"), { recursive: true });
  writeFileSync(join(outside, "secret.md"), "secret");
  mkdirSync(repo);
  symlinkSync(outside, join(repo, "out"));
  symlinkSync(join(outside, "secret.md"), join(repo, "linked.md"));
  const a = await create({ name: "Repo", settings: { folder: { kind: "existing", path: repo } } });
  const status = async (path: string, init?: Parameters<typeof call>[1]) =>
    (await call(`/${a.id}${path}`, init)).status;

  expect(await status("/docs/out/secret")).toBe(400);
  expect(await status("/docs/linked")).toBe(200); // a symlink that is the doc opens, read-only
  expect(await status("/docs/%2E%2E%2Frepo")).toBe(400);
  expect(await status("/docs/out/secret", { method: "DELETE" })).toBe(400);
  expect(await status("/docs/linked", { method: "DELETE" })).toBe(404);
  expect(await status("/doc-folders/out", { method: "DELETE" })).toBe(400);
  expect(await status("/doc-folders/out")).toBe(400);
  expect(await status("/move-doc-folder", { method: "POST", body: { from: "out", to: "moved" } })).toBe(400);
  expect(await status("/move-doc", { method: "POST", body: { from: "out/secret", to: "taken" } })).toBe(400);
  expect(await status("/doc-folders", { method: "POST", body: { name: "out/new" } })).toBe(400);
  expect(await status("/files?dir=out")).toBe(400);
  expect(await status("/files?dir=..")).toBe(400);
  expect(await status("/file/out/secret.md")).toBe(400);
  expect(await status("/file/linked.md")).toBe(200); // a symlink that is the file opens, read-only
  expect(await status("/file/linked.md", { method: "PUT", body: { text: "x" } })).not.toBe(200);
  expect(await status("/file/%2E%2E%2Foutside%2Fsecret.md")).toBe(400);
  expect(readFileSync(join(outside, "secret.md"), "utf8")).toBe("secret");
  expect(readdirSync(outside).sort()).toEqual(["inner", "secret.md"]);
});

test("Files › All lists any folder in the space's folder, hidden entries too, folders first", async () => {
  const { create, call, projects } = makeServer();
  const repo = join(projects, "all");
  mkdirSync(join(repo, "src/[id]"), { recursive: true });
  mkdirSync(join(repo, ".git"));
  for (const f of ["b.ts", "A.md", ".env", "src/x.ts"]) writeFileSync(join(repo, f), "");
  const a = await create({ name: "All", settings: { folder: { kind: "existing", path: repo } } });
  expect(await (await call(`/${a.id}/files`)).json()).toEqual([
    { name: ".git", folder: true },
    { name: "src", folder: true },
    { name: ".env", folder: false },
    { name: "A.md", folder: false },
    { name: "b.ts", folder: false },
  ]);
  expect(await (await call(`/${a.id}/files?dir=.git`)).json()).toEqual([]);
  // Folders without docs aren't docs folders, so they can't be moved or deleted as one.
  expect((await call(`/${a.id}/doc-folders/src`, { method: "DELETE" })).status).toBe(404);
  expect((await call(`/${a.id}/move-doc-folder`, { method: "POST", body: { from: "src", to: "x" } })).status).toBe(404);
  expect(existsSync(join(repo, "src/x.ts"))).toBe(true);
  expect(await (await call(`/${a.id}/files?dir=src`)).json()).toEqual([
    { name: "[id]", folder: true },
    { name: "x.ts", folder: false },
  ]);
  const auto = await create({ name: "Auto" });
  expect(await (await call(`/${auto.id}/files`)).json()).toEqual([]);
});

test("a file in the space's folder is served for the viewer: images as themselves, anything else as text", async () => {
  const { create, call, projects } = makeServer();
  const repo = join(projects, "viewer");
  mkdirSync(join(repo, ".github"), { recursive: true });
  writeFileSync(join(repo, "logo.SVG"), "<svg/>");
  writeFileSync(join(repo, "page.html"), "<script>1</script>");
  writeFileSync(join(repo, ".github/ci.yml"), "on: push");
  const a = await create({ name: "Viewer", settings: { folder: { kind: "existing", path: repo } } });
  const svg = await call(`/${a.id}/file/logo.SVG`);
  expect(svg.headers.get("content-type")).toBe("image/svg+xml");
  expect(svg.headers.get("content-security-policy")).toContain("sandbox");
  expect(await svg.text()).toBe("<svg/>");
  const html = await call(`/${a.id}/file/page.html`);
  expect(html.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(html.headers.get("x-content-type-options")).toBe("nosniff");
  expect(await (await call(`/${a.id}/file/.github/ci.yml`)).text()).toBe("on: push");
  expect((await call(`/${a.id}/file/gone.ts`)).status).toBe(404);
  expect((await call(`/${a.id}/file/.github`)).status).toBe(400);
  const auto = await create({ name: "Auto" });
  expect((await call(`/${auto.id}/file/x.ts`)).status).toBe(404);
});

test("a file is downloaded as an attachment with ?download, by the same path checks", async () => {
  const { create, call, projects } = makeServer();
  const repo = join(projects, "dl");
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, "my file.svg"), "<svg/>");
  const a = await create({ name: "Dl", settings: { folder: { kind: "existing", path: repo } } });
  const dl = await call(`/${a.id}/file/my%20file.svg?download`);
  expect(dl.headers.get("content-type")).toBe("application/octet-stream");
  expect(dl.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''my%20file.svg");
  expect(await dl.text()).toBe("<svg/>");
  expect((await call(`/${a.id}/file/%2E%2E%2Fx?download`)).status).toBe(400);
});

test("any text file is loaded with its version and saved only with If-Match at that version", async () => {
  const { create, call, projects } = makeServer();
  const repo = join(projects, "editor");
  mkdirSync(join(repo, "site"), { recursive: true });
  writeFileSync(join(repo, "site/index.html"), "<h1>Hi</h1>");
  const a = await create({ name: "Editor", settings: { folder: { kind: "existing", path: repo } } });
  const url = `/${a.id}/text/site/index.html`;
  const loaded = await call(url);
  const { version, text } = (await loaded.json()) as { version: string; text: string };
  expect(text).toBe("<h1>Hi</h1>");
  expect(loaded.headers.get("etag")).toBe(`"${version}"`);
  const put = (headers: Record<string, string>) => call(url, { method: "PUT", body: { text: "<h1>Yo</h1>" }, headers });
  expect((await put({})).status).toBe(428);
  expect((await put({ "if-match": "stale" })).status).toBe(412);
  expect((await put({ "if-match": `"${version}"` })).status).toBe(200);
  expect(readFileSync(join(repo, "site/index.html"), "utf8")).toBe("<h1>Yo</h1>");
  expect((await put({ "if-match": version })).status).toBe(412);
  expect((await call(`/${a.id}/text/../outside.txt`)).status).not.toBe(200);
  expect((await call(`/${a.id}/text/gone.ts`)).status).toBe(404);
  writeFileSync(join(repo, "logo.bin"), Buffer.from([0, 1, 2]));
  expect((await call(`/${a.id}/text/logo.bin`)).status).toBe(415);
});

test("links lead across spaces, docs list what links to them, and moves and renames keep links working", async () => {
  const { create, call, projects } = makeServer();
  const folder = (name: string, files: Record<string, string>) => {
    const path = join(projects, name);
    for (const [doc, text] of Object.entries(files)) {
      mkdirSync(join(path, doc, ".."), { recursive: true });
      writeFileSync(join(path, `${doc}.md`), text);
    }
    return { kind: "existing" as const, path };
  };
  const a = await create({
    name: "Alpha",
    settings: {
      folder: folder("alpha", { "notes/plan": "x", index: "[[notes/plan]], [[plan|the plan]], [[Beta:spec#Goals]]" }),
    },
  });
  const b = await create({ name: "Beta", settings: { folder: folder("beta", { spec: "Back to [[Alpha:plan]]" }) } });
  const read = (space: string, doc: string) => readFileSync(join(projects, space, `${doc}.md`), "utf8");
  const linkedFrom = async (id: string, doc: string) => (await call(`/${id}/linked-from/${doc}`)).json();

  const index = await (await call("/doc-index")).json();
  expect(index).toContainEqual({ id: a.id, name: "Alpha", path: "Alpha", docs: ["index", "notes/plan"] });
  expect(index).toContainEqual({ id: b.id, name: "Beta", path: "Beta", docs: ["spec"] });
  expect(await linkedFrom(a.id, "notes/plan")).toEqual([
    { space: a.id, spacePath: "Alpha", doc: "index" },
    { space: b.id, spacePath: "Beta", doc: "spec" },
  ]);
  expect(await linkedFrom(b.id, "spec")).toEqual([{ space: a.id, spacePath: "Alpha", doc: "index" }]);

  // Moving the doc rewrites the links that no longer lead to it, keeping labels and headers.
  const moved = await call(`/${a.id}/move-doc`, { method: "POST", body: { from: "notes/plan", to: "plans/2026" } });
  expect(await moved.text()).toBe("");
  expect(read("alpha", "index")).toBe("[[plans/2026]], [[plans/2026|the plan]], [[Beta:spec#Goals]]");
  expect(read("beta", "spec")).toBe("Back to [[Alpha:plans/2026]]");
  // So does moving the folder it's in, and renaming a space.
  await call(`/${a.id}/move-doc-folder`, { method: "POST", body: { from: "plans", to: "old/plans" } });
  expect(read("beta", "spec")).toBe("Back to [[Alpha:old/plans/2026]]");
  expect((await call(`/${b.id}`, { method: "PATCH", body: { name: "Gamma" } })).status).toBe(200);
  // The links follow in the background.
  await vi.waitFor(() =>
    expect(read("alpha", "index")).toBe("[[old/plans/2026]], [[old/plans/2026|the plan]], [[Gamma:spec#Goals]]"),
  );
  expect(await linkedFrom(a.id, "old/plans/2026")).toHaveLength(2);
  // Links name a space by its path from Home, so moving it rewrites them too.
  const work = await create({ name: "Work" });
  expect((await call(`/${b.id}/move`, { method: "POST", body: { parentId: work.id } })).status).toBe(200);
  // The response comes once the move is applied; the links follow in the background.
  await vi.waitFor(() =>
    expect(read("alpha", "index")).toBe("[[old/plans/2026]], [[old/plans/2026|the plan]], [[Work/Gamma:spec#Goals]]"),
  );
});

test("a space's name is unique among its siblings: create, rename and move refuse a taken one", async () => {
  const { create, call } = makeServer();
  const a = await create({ name: "Notes" });
  const other = await create({ name: "Other" });
  const inner = await create({ name: "Notes", parentId: other.id });
  const refused = async (res: Response) => {
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/already has a space named Notes/);
  };
  await refused(await call("", { method: "POST", body: { name: "Notes" } }));
  await refused(await call(`/${other.id}`, { method: "PATCH", body: { name: "Notes" } }));
  await refused(await call(`/${inner.id}/move`, { method: "POST", body: { parentId: HOME_SPACE_ID, index: 0 } }));
  await refused(await call(`/${a.id}/move`, { method: "POST", body: { parentId: other.id } }));
  // Nor can a name hold what a link to its docs gives meaning to.
  for (const name of ["Pi|pe", "X/Y", "a]]b", "h#1"])
    expect((await call("", { method: "POST", body: { name } })).status).toBe(400);
  // Its own name again is fine.
  expect((await call(`/${a.id}`, { method: "PATCH", body: { name: "Notes" } })).status).toBe(200);
});

test("settings: a space's settings change one at a time, and a null role or model is unset", async () => {
  const { create, call, projects } = makeServer();
  const a = await create({ name: "A", settings: { role: "builder", model: "opus" } });
  const patch = async (body: unknown) => {
    const res = await call(`/${a.id}`, { method: "PATCH", body });
    return { status: res.status, space: res.ok ? Space.parse(await res.json()) : undefined };
  };

  expect((await patch({ name: "Apple", settings: { permissionMode: "plan" } })).space).toMatchObject({
    name: "Apple",
    settings: { ...builtIn, role: "builder", model: "opus", permissionMode: "plan" },
  });
  const unset = (await patch({ settings: { role: null, model: null } })).space?.settings;
  expect(unset).not.toHaveProperty("role");
  expect(unset).not.toHaveProperty("model");

  // A picked folder is checked, as its real path; Meatspace's own kinds can't be picked here.
  mkdirSync(join(projects, "repo"));
  const picked = await patch({ settings: { folder: { kind: "existing", path: join(projects, "repo/") } } });
  expect(picked.space?.settings.folder).toEqual({ kind: "existing", path: realpathSync(join(projects, "repo")) });
  expect((await patch({ settings: { folder: { kind: "existing", path: "/etc" } } })).status).toBe(400);
  expect((await patch({ settings: { folder: { kind: "new-repo" } } })).status).toBe(400);
  expect((await patch({ settings: { host: "nowhere" } })).status).toBe(400);
  expect((await patch({ name: " " })).status).toBe(400);
  expect((await call("/nope", { method: "PATCH", body: { name: "X" } })).status).toBe(404);
});

test("settings: moving to another host starts from Auto there, unless a folder there is picked", async () => {
  const { create, call, projects } = makeServer();
  const patch = (id: string, settings: unknown) => call(`/${id}`, { method: "PATCH", body: { settings } });
  const made = await create({ name: "Repo", settings: { folder: { kind: "new-repo" } } });
  // An old page sends the host alone: refused, so nothing is left behind unsaid.
  expect((await patch(made.id, { host: "far" })).status).toBe(409);
  const moved = Space.parse(await (await patch(made.id, { host: "far", folder: { kind: "auto" } })).json());
  expect(moved.settings).toMatchObject({ host: "far", folder: { kind: "auto" } });
  expect(moved.settings.folder).not.toHaveProperty("path");

  // Back again: its own folder, not a new empty one.
  const back = Space.parse(await (await patch(made.id, { host: "local", folder: { kind: "auto" } })).json());
  expect(back.settings.folder).toEqual(made.settings.folder);

  const existing = await create({ name: "Here", settings: { folder: { kind: "existing", path: projects } } });
  // A folder picked is checked on the new host.
  expect((await patch(existing.id, { host: "far", folder: { kind: "existing", path: projects } })).status).toBe(400);
  const both = await patch(existing.id, { host: "far", folder: { kind: "existing", path: "/srv/x" } });
  expect(Space.parse(await both.json()).settings).toMatchObject({
    host: "far",
    folder: { kind: "existing", path: "/srv/x" },
  });
});

test("a folder's docs and links are kept until it changes, and changes made outside are seen", async () => {
  const { create, call, projects, store, folders } = makeServer();
  const here = await create({ name: "Here", settings: { folder: { kind: "existing", path: projects } } });
  await writeDoc(call, here.id, "old", "x");
  const wiki = new Wiki(store, folders);
  expect(await wiki.linkedFrom(here.id, "old")).toEqual([]);
  const walked = vi.fn();
  const files = folders.files.bind(folders);
  vi.spyOn(folders, "files").mockImplementation((id) => {
    const f = files(id) as SpaceFiles;
    return {
      ...f,
      docTree: () => {
        if (id === here.id) walked();
        return f.docTree();
      },
    };
  });
  expect(await wiki.linkedFrom(here.id, "old")).toEqual([]);
  expect(walked).not.toHaveBeenCalled();
  writeFileSync(join(projects, "todo.md"), "Read [[old]].");
  await until(async () => (await wiki.linkedFrom(here.id, "old")).length === 1);
  expect((await wiki.linkedFrom(here.id, "old")).map((d) => d.doc)).toEqual(["todo"]);
  // A rename keeps links right through the cache, and a changed folder is seen again after it.
  await wiki.keepLinks(
    () => renameSync(join(projects, "old.md"), join(projects, "new.md")),
    (s, doc) => (s === here.id && doc === "old" ? "new" : undefined),
  );
  expect(readFileSync(join(projects, "todo.md"), "utf8")).toBe("Read [[new]].");
});

test("a space can be at the root beside Home: listed marked, its own path, and back under a space", async () => {
  const { create, tree, call, store } = makeServer();
  const work = await create({ name: "Work" });
  const a = await create({ name: "Alpha", parentId: work.id });
  const child = await create({ name: "Child", parentId: a.id });

  const moved = await call(`/${a.id}/move`, { method: "POST", body: { parentId: null } });
  expect(await moved.json()).toMatchObject({ id: a.id, parentId: null });
  expect(store.path(child.id)).toEqual(["Alpha", "Child"]);
  expect(store.subtree(HOME_SPACE_ID).has(a.id)).toBe(false);
  const home = await tree();
  expect(shape(home)).toEqual({ Home: ["Work", { Alpha: ["Child"] }] });
  expect(home.children.map((c) => c.root)).toEqual([undefined, true]);

  // Names are unique across the root and Home's children, which paths don't tell apart.
  expect((await call("", { method: "POST", body: { name: "Alpha" } })).status).toBe(409);
  expect((await call("", { method: "POST", body: { name: "Work", parentId: null } })).status).toBe(409);
  expect((await call("", { method: "POST", body: { name: "Home", parentId: null } })).status).toBe(409);
  expect((await call(`/${a.id}`, { method: "PATCH", body: { name: "Work" } })).status).toBe(409);
  const beta = await create({ name: "Beta", parentId: null });
  expect(beta.parentId).toBeNull();

  await call(`/${a.id}/move`, { method: "POST", body: { parentId: work.id } });
  expect(store.path(child.id)).toEqual(["Work", "Alpha", "Child"]);
  expect((await call(`/${beta.id}`, { method: "DELETE" })).status).toBe(204);
});
