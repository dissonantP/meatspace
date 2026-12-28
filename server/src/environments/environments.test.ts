import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EnvironmentKind, HostSettings, Space } from "@meatspace/shared";
import { Hono } from "hono";
import { expect, test, vi } from "vitest";
import { ConflictError } from "../agents/manager";
import { editSettings, loadSettings } from "../settings";
import { SpaceStore } from "../spaces/store";
import { type EnvironmentDeps, Environments } from "./admin";
import { environmentRoutes } from "./routes";
import { installScript, LOOKED, LOSS, lossesScript } from "./scripts";

/** A kind made of plain commands: create makes the folder named after the environment, delete removes it. */
const kindIn = (root: string, change: Partial<EnvironmentKind> = {}): EnvironmentKind => ({
  prefix: ["sh", "-c", "cat", "{name}"],
  createCommand: ["mkdir", `${root}/{name}`],
  deleteCommand: ["rmdir", `${root}/{name}`],
  folders: [],
  level: "replies-only",
  claudeAccount: false,
  ...change,
});

/** Meatspace's side of it, without the server: hosts kept in settings.json, and a machine that connects at once. */
function setUp(deps: Partial<EnvironmentDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "environments-"));
  const root = join(dir, "vendor");
  mkdirSync(root);
  writeFileSync(join(dir, "installer.sh"), "");
  const spaces = new SpaceStore(dir, () => ({}));
  const hosts = {
    save: vi.fn((name: string, settings: HostSettings, more?: { with?: object }) => {
      editSettings(dir, (raw) => {
        const all = (raw.hosts ?? {}) as Record<string, object>;
        raw.hosts = { ...all, [name]: { ...all[name], ...settings, ...more?.with } };
      });
      return { name, roots: [], connected: false };
    }),
    removable: vi.fn((name: string) => {
      if (spaces.hosts().has(name)) throw new ConflictError(`spaces are on ${name}`);
    }),
    remove: (name: string) =>
      editSettings(dir, (raw) => {
        delete (raw.hosts as Record<string, object>)[name];
      }),
  };
  const all: EnvironmentDeps = {
    configDir: dir,
    dataDir: dir,
    hosts,
    machines: { tryNow: async () => {}, whenConnected: async () => {}, error: () => undefined, folders: () => [] },
    wake: () => undefined,
    spaces,
    createSpace: async ({ settings, ...req }) =>
      spaces.create({ ...req, settings: { host: settings?.host, folder: { kind: "auto" } } }),
    installer: join(dir, "installer.sh"),
    ...deps,
  };
  const environments = new Environments(all);
  const make = async (name = "Space") => {
    const space: Space = await environments.create({
      kind: "Box",
      space: { parentId: spaces.tree().id, name, settings: {} },
    });
    return { space, name: space.settings.host as string };
  };
  const one = () => environments.list().environments[0];
  const reaches = (state: string) => vi.waitFor(() => expect(one()?.state).toBe(state), { timeout: 10_000 });
  return { dir, root, spaces, hosts, deps: all, environments, make, one, reaches };
}

test("makes a space on a new environment, with a name of letters, digits and dashes in the commands", async () => {
  const { dir, root, environments, make, reaches } = setUp();
  environments.saveKind("Box", kindIn(root));
  const { space, name } = await make();
  expect(name).toMatch(/^box-[0-9a-f]{6}$/);
  expect(space.settings.folder).toEqual({ kind: "auto" });
  await reaches("ready");
  expect(existsSync(join(root, name))).toBe(true);
  // Its own Claude login unless the kind says otherwise, and replies only.
  expect(loadSettings(dir).hosts[name]).toMatchObject({ ownClaudeAccount: true, level: "replies-only" });
});

test("a kind's commands have to say which environment they're about", () => {
  const { root, environments } = setUp();
  expect(() => environments.saveKind("Box", kindIn(root, { deleteCommand: ["rm", "-rf", root] }))).toThrow("{name}");
});

test("no shell reads the commands, so nothing in them is run", async () => {
  const { root, environments, make, reaches } = setUp();
  environments.saveKind("Box", kindIn(root, { createCommand: ["mkdir", `${root}/{name};touch ${root}/pwned`] }));
  await make();
  await reaches("failed");
  expect(existsSync(join(root, "pwned"))).toBe(false);
});

test("a failed create says what the command said, stays listed, and is tried again after a delete", async () => {
  const { root, environments, make, one, reaches } = setUp();
  const script = `echo "quota exceeded" >&2; exit 3`;
  environments.saveKind("Box", kindIn(root, { createCommand: ["sh", "-c", script, "{name}"] }));
  const { name } = await make();
  await reaches("failed");
  expect(one()).toMatchObject({ name, said: "quota exceeded", error: "Create failed: the command ended with 3" });
  // Part of it was made.
  mkdirSync(join(root, name));
  environments.saveKind("Box", kindIn(root));
  environments.retry(name);
  // mkdir would fail on what was left.
  await reaches("ready");
});

test("delete runs the command as it was at create, refuses while a space is on it, and only knows its own", async () => {
  const { root, spaces, environments, make, reaches } = setUp();
  environments.saveKind("Box", kindIn(root));
  const { space, name } = await make();
  await reaches("ready");
  await expect(environments.remove(name)).rejects.toThrow("spaces are on");
  await expect(environments.remove("somebody-elses")).rejects.toThrow("no environment");
  expect(() => environments.removeKind("Box")).toThrow("delete them first");
  environments.saveKind("Box", kindIn(root, { deleteCommand: ["false", "{name}"] }));
  spaces.delete(space.id);
  await environments.remove(name);
  await vi.waitFor(() => expect(environments.list().environments).toEqual([]));
  expect(existsSync(join(root, name))).toBe(false);
});

test("a delete that fails stays listed until it works or the user forgets it", async () => {
  const { root, spaces, environments, make, one, reaches } = setUp();
  environments.saveKind("Box", kindIn(root, { deleteCommand: ["false", "{name}"] }));
  const { space, name } = await make();
  await reaches("ready");
  spaces.delete(space.id);
  await environments.remove(name);
  await reaches("failed");
  expect(one()).toMatchObject({ deleteFailed: true });
  await environments.remove(name, { forget: true });
  expect(environments.list().environments).toEqual([]);
});

test("deleting one while it's being made stops that first", async () => {
  const { root, spaces, environments, make, reaches } = setUp();
  environments.saveKind("Box", kindIn(root, { createCommand: ["sh", "-c", "sleep 60", "{name}"] }));
  const { space, name } = await make();
  await reaches("creating");
  expect(environments.atWork()).toEqual([name]);
  spaces.delete(space.id);
  mkdirSync(join(root, name));
  await environments.remove(name);
  await vi.waitFor(() => expect(environments.list().environments).toEqual([]));
});

test("after a restart a create that was running is marked failed, and an install goes on", async () => {
  const { root, deps, environments, make, reaches } = setUp();
  environments.saveKind("Box", kindIn(root, { createCommand: ["sh", "-c", "sleep 60", "{name}"] }));
  await make();
  await reaches("creating");
  await environments.close();
  const next = new Environments(deps);
  next.resume();
  expect(next.list().environments[0]).toMatchObject({ state: "failed", error: expect.stringContaining("restarted") });

  const later = setUp();
  later.environments.saveKind("Box", kindIn(later.root, { prefix: ["sh", "-c", "sleep 60", "{name}"] }));
  await later.make();
  await later.reaches("installing");
  await later.environments.close();
  later.environments.saveKind("Box", kindIn(later.root));
  const resumed = new Environments(later.deps);
  resumed.resume();
  expect(resumed.list().environments[0]?.state).toBe("installing");
  await resumed.close();
});

test("only the user can reach any of it", async () => {
  const { environments } = setUp();
  const app = new Hono()
    .use(async (c, next) => {
      c.set("agentSession", "an-agent");
      await next();
    })
    .route("/api/environments", environmentRoutes(environments));
  for (const [method, path] of [
    ["GET", "/api/environments"],
    ["POST", "/api/environments"],
    ["PUT", "/api/environments/kinds/Box"],
    ["POST", "/api/environments/box-1/retry"],
    ["DELETE", "/api/environments/box-1"],
  ] as const)
    expect((await app.request(path, { method })).status, `${method} ${path}`).toBe(403);
});

test("the installer is given the folders and flags as they are, with the folders made first", () => {
  const home = mkdtempSync(join(tmpdir(), "environments-home-"));
  const installer = 'printf "%s\\n" "$@"';
  const out = execFileSync("sh", {
    input: installScript(installer, ["~/it's $(here)", `${home}/b c`], true),
    env: { HOME: home, PATH: process.env.PATH },
    encoding: "utf8",
  });
  expect(out.split("\n")).toEqual(["--folder", "~/it's $(here)", "--folder", `${home}/b c`, "--claude-accounts", ""]);
  expect(existsSync(`${home}/it's $(here)`)).toBe(true);
  expect(existsSync(`${home}/b c`)).toBe(true);
});

test("the look for losses names the repos with work that's nowhere else", () => {
  const home = mkdtempSync(join(tmpdir(), "environments-losses-"));
  const git = (repo: string, ...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  const repo = (name: string) => {
    const path = join(home, "work", name);
    mkdirSync(path, { recursive: true });
    git(path, "init", "-q");
    return path;
  };
  const [dirty, committed] = [repo("dirty"), repo("committed only here")];
  repo("empty");
  // Commits on no branch.
  const detached = repo("detached");
  git(detached, "commit", "-q", "--allow-empty", "-m", "a");
  git(detached, "checkout", "-q", "--detach");
  git(detached, "branch", "-q", "-D", "@{-1}");
  writeFileSync(join(dirty, "a"), "a");
  git(committed, "commit", "-q", "--allow-empty", "-m", "a");
  const out = execFileSync("sh", { input: lossesScript([join(home, "work")]), encoding: "utf8" });
  expect(out.trim().split("\n").sort()).toEqual(
    [LOOKED, `${LOSS}${committed}`, `${LOSS}${detached}`, `${LOSS}${dirty}`].sort(),
  );
  expect(readFileSync(join(dirty, "a"), "utf8")).toBe("a");
});

test("on hold nothing is run, and a kind isn't replaced by one added under its name", async () => {
  const held = setUp();
  held.environments.saveKind("Box", kindIn(held.root));
  expect(() => held.environments.saveKind("Box", kindIn(held.root), { onlyNew: true })).toThrow("already");
  const { space, name } = await held.make();
  await held.reaches("ready");
  held.spaces.delete(space.id);
  const next = new Environments({ ...held.deps, onHold: true });
  await expect(next.remove(name)).rejects.toThrow("on hold");
  expect(await next.losses(name)).toEqual({ error: "Meatspace is on hold" });
  expect(existsSync(join(held.root, name))).toBe(true);
});
