import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SpaceWithState } from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { expect, test } from "vitest";
import { resolveRemoteFolder } from "../agents/hosts";
import { NotFoundError as HostNotFoundError } from "../agents/manager";
import { FolderError, resolveWorkingFolder } from "../agents/registry";
import { makeTestAgents } from "../agents/testing/fake";
import { createApp } from "../app";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { commandWork } from "../hosts/work";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { newSpaceSettings, SpaceDefaultsSetting } from "./defaults";
import { SpaceFolders } from "./folders";
import { SpaceStore } from "./store";
import { makeTestSpaceAgents } from "./testing";

// QA flows for task 173: deleting a space whose folder was made on another host cleans it up there.

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `meatspace-qa173-${name}-`));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/**
 * The host `box` is another machine reached through a wrapper prefix that logs every script it's given and
 * runs it here; while `offline` exists the wrapper fails as an unreachable host would.
 */
function makeServer() {
  const dir = tmp("config");
  const boxRoot = tmp("box");
  const log = join(dir, "box.log");
  const offline = join(dir, "offline");
  const wrapper = join(dir, "box-prefix");
  writeFileSync(
    wrapper,
    `#!/bin/sh\n[ -e '${offline}' ] && { echo 'ssh: connect to host box: No route to host' >&2; exit 255; }\nscript=$(cat)\nprintf '%s\\n---\\n' "$script" >> '${log}'\nprintf '%s' "$script" | "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  const testAgents = makeTestAgents();
  const spaceDefaults = new SpaceDefaultsSetting(dir);
  const store = new SpaceStore(dir, () => newSpaceSettings(spaceDefaults, testAgents.roles));
  const root = join(dir, "spaces");
  const resolveFolder = (path: string, host = "local") => {
    if (host === "box") return resolveRemoteFolder(path, [boxRoot]);
    return resolveWorkingFolder(path, [root]);
  };
  const checkHost = (host: string) => {
    if (!["local", "box"].includes(host)) throw new HostNotFoundError(`no host ${host}`);
  };
  const remote = (host: string) => {
    if (host !== "box") throw new FolderError(`${host} has no command prefix`);
    return { work: commandWork([wrapper]), root: boxRoot };
  };
  const folders = new SpaceFolders(store, {
    attachments: "/tmp/meatspace-test-attachments",
    root: () => root,
    resolveFolder,
    checkHost,
    remote,
  });
  const app = createApp({
    auth,
    ...testAgents,
    spaces: { store, folders },
    spaceAgents: makeTestSpaceAgents(testAgents, store, folders),
    spaceDefaults,
    terminals: new FakeTerminalBackend(),
  });
  const call = (path: string, init: { method?: string; body?: unknown } = {}) =>
    app.request(`/api/spaces${path}`, {
      method: init.method,
      headers: { cookie, "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const create = async (body: unknown) => {
    const res = await call("", { method: "POST", body });
    expect(res.status, await res.clone().text()).toBe(201);
    return SpaceWithState.parse(await res.json());
  };
  const makeRepo = () => {
    const repo = join(boxRoot, "repo");
    mkdirSync(repo);
    git(repo, "init", "--quiet", "-b", "main");
    writeFileSync(join(repo, "README.md"), "# Repo");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=q", "-c", "user.email=q@q", "commit", "--quiet", "-m", "first");
    return repo;
  };
  const scripts = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  return { call, create, makeRepo, scripts, boxRoot, offline };
}

const pathOf = (s: SpaceWithState) => s.settings.folder?.path as string;

test("deleting a new-repo space on another host with its files removes its folder through the host's prefix", async () => {
  const { call, create, scripts, boxRoot } = makeServer();
  // A name a shell would trip on, to see it's quoted on the way to the host.
  const space = await create({
    name: "It's $(touch pwned) a `repo`",
    settings: { host: "box", folder: { kind: "new-repo" } },
  });
  const path = pathOf(space);
  expect(path.startsWith(`${boxRoot}/`)).toBe(true);
  expect(existsSync(join(path, ".git"))).toBe(true);

  // An empty new repo still has .git, so it has files.
  expect(await (await call(`/${space.id}/deletion`)).json()).toEqual({ subspaces: [], files: true });
  expect((await call(`/${space.id}?files=true`, { method: "DELETE" })).status).toBe(204);
  expect(existsSync(path)).toBe(false);
  expect(scripts()).toContain(`rm -rf -- '${path.replaceAll("'", `'\\''`)}'`);
  expect((await call(`/${space.id}`)).status).toBe(404);
  expect(existsSync(join(process.cwd(), "pwned"))).toBe(false);
});

test("deleting a new-worktree space on another host removes the worktree from its repo there, keeping the branch", async () => {
  const { call, create, makeRepo, scripts } = makeServer();
  const repo = makeRepo();
  const space = await create({ name: "Feature", settings: { host: "box", folder: { kind: "new-worktree", repo } } });
  const path = pathOf(space);
  expect(git(repo, "worktree", "list")).toContain(path);
  writeFileSync(join(path, "dirty.txt"), "uncommitted");

  expect((await call(`/${space.id}?files=true`, { method: "DELETE" })).status).toBe(204);
  expect(existsSync(path)).toBe(false);
  expect(git(repo, "worktree", "list")).not.toContain(path);
  expect(git(repo, "branch", "--list")).toContain("feature");
  expect(scripts()).toMatch(/worktree.*remove.*--force/);
});

test("without ?files=true the folder on the host stays, and the space is gone", async () => {
  const { call, create } = makeServer();
  for (const q of ["", "?files=false"]) {
    const space = await create({ name: `Keep${q.length}`, settings: { host: "box", folder: { kind: "new-repo" } } });
    expect((await call(`/${space.id}${q}`, { method: "DELETE" })).status).toBe(204);
    expect((await call(`/${space.id}`)).status).toBe(404);
    expect(existsSync(pathOf(space))).toBe(true);
  }
});

test("the deletion report counts an empty folder on the host as no files, and a deleted folder as none", async () => {
  const { call, create } = makeServer();
  const space = await create({ name: "Bare", settings: { host: "box", folder: { kind: "new-repo" } } });
  execFileSync("rm", ["-rf", join(pathOf(space), ".git")]);
  expect(await (await call(`/${space.id}/deletion`)).json()).toEqual({ subspaces: [], files: false });
  execFileSync("rm", ["-rf", pathOf(space)]);
  expect(await (await call(`/${space.id}/deletion`)).json()).toEqual({ subspaces: [], files: false });
  expect((await call(`/${space.id}?files=true`, { method: "DELETE" })).status).toBe(204);
});

test("a host that can't be reached: the space is still deleted, its folder there is left alone", async () => {
  const { call, create, offline } = makeServer();
  const space = await create({ name: "Away", settings: { host: "box", folder: { kind: "new-repo" } } });
  writeFileSync(offline, "");
  const deletion = await call(`/${space.id}/deletion`);
  expect(deletion.status).toBe(200);
  expect((await call(`/${space.id}?files=true`, { method: "DELETE" })).status).toBe(204);
  expect((await call(`/${space.id}`)).status).toBe(404);
  expect(existsSync(pathOf(space))).toBe(true);
});

test("a mixed subtree: local and remote folders both go, an Existing folder on the host never does", async () => {
  const { call, create, makeRepo, boxRoot } = makeServer();
  const repo = makeRepo();
  const mine = join(boxRoot, "mine");
  mkdirSync(mine);
  writeFileSync(join(mine, "keep.txt"), "x");
  const top = await create({ name: "Top", settings: { folder: { kind: "new-repo" } } });
  const remoteRepo = await create({
    name: "R",
    parentId: top.id,
    settings: { host: "box", folder: { kind: "new-repo" } },
  });
  const wt = await create({ name: "W", parentId: remoteRepo.id, settings: { folder: { kind: "new-worktree", repo } } });
  const existing = await create({
    name: "E",
    parentId: top.id,
    settings: { host: "box", folder: { kind: "existing", path: mine } },
  });
  expect(wt.settings.host).toBe("box");
  expect(await (await call(`/${top.id}/deletion`)).json()).toMatchObject({
    subspaces: [
      { name: "R", host: "box" },
      { name: "E", host: "box" },
      { name: "W", host: "box" },
    ],
    files: true,
  });
  expect((await call(`/${top.id}?files=true`, { method: "DELETE" })).status).toBe(204);
  for (const s of [top, remoteRepo, wt]) expect(existsSync(pathOf(s))).toBe(false);
  expect(existsSync(join(pathOf(existing), "keep.txt"))).toBe(true);
  expect(git(repo, "worktree", "list")).not.toContain(pathOf(wt));
});
