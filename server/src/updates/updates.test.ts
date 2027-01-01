import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import { updateRoutes } from "./routes";
import { DEPLOY_LOCK, Updates } from "./updates";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8" });

function commit(repo: string, file: string) {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), `${file}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", file);
}

/** A repo (`source`), and a checkout cloned from it. */
function setup({ service = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "updates-"));
  const source = join(dir, "source");
  const root = join(dir, "app");
  const configDir = join(dir, "config");
  mkdirSync(source);
  git(source, "init", "-q", "-b", "main");
  commit(source, "one");
  git(dir, "clone", "-q", source, root);
  mkdirSync(configDir);
  const updates = new Updates({
    root,
    configDir,
    isService: async () => service,
    working: () => [{ name: "a space", doing: "a turn" }],
    agentsApart: true,
  });
  return { source, root, configDir, updates };
}

test("finds what's newer where it was cloned from", async () => {
  const { source, updates } = setup();
  await updates.check();
  expect((await updates.info()).newer).toBeUndefined();
  commit(source, "two");
  await updates.check();
  const { newer, running, kind, problem } = await updates.info({ blockers: true });
  expect(kind).toBe("button");
  expect(newer?.commit).toBeDefined();
  expect(newer?.commit).not.toBe(running?.commit);
  expect(problem).toBeUndefined();
});

test.each<[string, (root: string) => void, RegExp]>([
  ["local changes", (root) => appendFileSync(join(root, "one"), "mine\n"), /local changes: one/],
  ["commits of its own", (root) => commit(root, "mine"), /diverged/],
  ["another branch", (root) => void git(root, "switch", "-qc", "mine"), /branch mine doesn't follow/],
  ["no branch", (root) => void git(root, "checkout", "-q", "--detach"), /isn't on a branch/],
])("won't update a checkout with %s", async (_, change, why) => {
  const { source, root, updates } = setup();
  commit(source, "two");
  await updates.check();
  change(root);
  await updates.check();
  const refused = (await updates.info({ blockers: true })).problem ?? "";
  expect(refused).toMatch(why);
  await expect(updates.start()).rejects.toThrow(why);
});

test("is offered on a clone of the repo Meatspace is developed in", async () => {
  const { source, root, updates } = setup();
  commit(source, "scripts/publish.sh");
  git(root, "pull", "-q");
  expect((await updates.info()).kind).toBe("button");
});

test("is offered where deploy.sh has run, and refused only while it runs", async () => {
  const { source, configDir, updates } = setup();
  commit(source, "two");
  await updates.check();
  const lock = join(configDir, DEPLOY_LOCK);
  writeFileSync(lock, "");
  expect((await updates.info()).kind).toBe("button");
  // As deploy.sh holds it: it says so once it has it, and lets go when its input ends.
  const deploy = spawn("flock", ["--close", lock, "sh", "-c", "echo; cat"]);
  await once(deploy.stdout, "data");
  await expect(updates.start()).rejects.toThrow("deploy.sh is running");
  deploy.stdin.end();
  await once(deploy, "close");
});

test("runs the update holding deploy.sh's lock", async () => {
  const { source, root, configDir, updates } = setup();
  commit(source, "deploy/update.ts");
  git(root, "pull", "-q");
  commit(source, "two");
  // Stand-ins: nothing is running, and what would be started is written down.
  const bin = mkdtempSync(join(tmpdir(), "bin-"));
  const args = join(bin, "args");
  writeFileSync(join(bin, "systemctl"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  writeFileSync(join(bin, "systemd-run"), `#!/bin/sh\nprintf '%s\\n' "$@" >'${args}'\n`, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  try {
    await updates.start();
  } finally {
    vi.unstubAllEnvs();
  }
  const lock = join(configDir, DEPLOY_LOCK);
  expect(readFileSync(args, "utf8")).toContain(
    ["flock", "--nonblock", "--close", lock, process.execPath, join(root, ".update/update.ts")].join("\n"),
  );
});

test("without a service to restart, shows that it's by hand", async () => {
  const { updates } = setup({ service: false });
  expect((await updates.info()).kind).toBe("by-hand");
  await expect(updates.start()).rejects.toThrow("can't update itself");
});

test("agents can't read, set or start anything", async () => {
  const { updates, configDir } = setup();
  const routes = updateRoutes(updates);
  const asAgent = new (await import("hono")).Hono<object>()
    .use(async (c, next) => {
      c.set("agentSession" as never, "agent" as never);
      await next();
    })
    .route("/", routes);
  for (const [method, path] of [
    ["GET", "/"],
    ["GET", "/preview"],
    ["PUT", "/settings"],
    ["POST", "/check"],
    ["POST", "/start"],
  ] as const)
    expect((await asAgent.request(path, { method })).status).toBe(403);
  expect(() => readFileSync(join(configDir, "updates.json"))).toThrow();
});

test("the daily look can be switched off", async () => {
  const { updates } = setup();
  const res = await updateRoutes(updates).request("/settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ check: false }),
  });
  expect(res.status).toBe(204);
  expect((await updates.info()).check).toBe(false);
});
