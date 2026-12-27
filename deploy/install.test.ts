import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, onTestFinished, test } from "vitest";

const script = resolve(import.meta.dirname, "../install.sh");
const dir = mkdtempSync(join(tmpdir(), "meatspace-install-"));
// With MEATSPACE_UNIT_DIR set, install.sh writes the unit there and leaves systemctl alone.
// What runs the agents goes beside the repo's own packages, which it links: they're too much for a copy in /tmp.
const cache = resolve(import.meta.dirname, "../node_modules/.cache");
mkdirSync(cache, { recursive: true });
const agents = mkdtempSync(join(cache, "install-test-"));
const env = {
  ...process.env,
  MEATSPACE_UNIT_DIR: dir,
  MEATSPACE_AGENTS_DIR: agents,
  MEATSPACE_CONFIG: join(dir, "config"),
  MEATSPACE_NODE: process.execPath,
};
const run = (...args: string[]) => spawnSync(script, args, { env, encoding: "utf8" });

beforeAll(() => {
  execFileSync("npm", ["run", "build"], { cwd: resolve(import.meta.dirname, "../server"), stdio: "ignore" });
}, 60_000);
afterAll(() => rmSync(agents, { recursive: true, force: true }));

test("the service step renders the unit for the Pi's network and config", () => {
  expect(run("apply", "service").status).toBe(0);
  const unit = readFileSync(join(dir, "meatspace.service"), "utf8");
  expect(unit).toContain("Environment=MEATSPACE_ADDR=10.200.252.1:8095");
  expect(unit).toContain("Environment=MEATSPACE_ALLOWED_SOURCE=10.200.252.2");
  expect(unit).toContain(`Environment=MEATSPACE_CONFIG=${join(dir, "config")}`);
  expect(unit).toContain(`Environment=MEATSPACE_NODE=${process.execPath}`);
  // Or one agent killed for memory would take the server and every other agent with it.
  expect(unit).toContain("\nOOMPolicy=continue\n");
  expect(unit).not.toMatch(/@[A-Z]+@/);
  expect(unit).toContain("run.sh --agents %t/meatspace-agents\n");
  expect(run("check", "service").status).toBe(0);
}, 60_000);

test("with it comes what runs the agents, in a folder per version of its own", () => {
  expect(run("apply", "service").status).toBe(0);
  const [version = "", ...others] = readdirSync(agents);
  expect(others).toEqual([]);
  const unit = readFileSync(join(dir, "meatspace-agents.service"), "utf8");
  expect(unit).toContain(`ExecStart=${join(agents, version)}/run.sh run-agents %t/meatspace-agents\n`);
  expect(unit).toContain("\nOOMPolicy=continue\n");
  expect(unit).not.toMatch(/@[A-Z]+@/);
  // An agent's own server would take them as its own.
  expect(unit).not.toMatch(/MEATSPACE_(ADDR|ALLOWED_SOURCE|CONFIG)=/);
  expect(unit).toContain(`\nEnvironment=MEATSPACE_NODE=${process.execPath}\n`);
  expect(existsSync(join(agents, version, "node_modules/@agentclientprotocol/claude-agent-acp"))).toBe(true);
  expect(run("check", "agents").status).toBe(0);

  // An older version goes once this one is in, and nothing else that's in there.
  mkdirSync(join(agents, "0123456789ab"));
  mkdirSync(join(agents, "something-else"));
  rmSync(join(agents, version), { recursive: true });
  expect(run("check", "agents").status).toBe(1);
  expect(run("apply", "agents").status).toBe(0);
  expect(readdirSync(agents).sort()).toEqual([version, "something-else"].sort());
}, 60_000);

/**
 * install.sh with stand-ins for systemd, in a home of its own. `runs`: the copy that runs the agents has the folder of
 * another version, and says that it speaks this protocol.
 */
function withSystemd(runs?: { protocol: number }) {
  const home = mkdtempSync(join(tmpdir(), "meatspace-install-home-"));
  const [bin, runtime, log] = [join(home, "bin"), join(home, "run"), join(home, "log")];
  for (const d of [bin, join(runtime, "meatspace-agents")]) mkdirSync(d, { recursive: true });
  const copies = mkdtempSync(join(cache, "install-test-"));
  const old = join(copies, "0123456789ab");
  let pid = 0;
  if (runs) {
    mkdirSync(old);
    writeFileSync(join(old, "package.json"), JSON.stringify(runs));
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: old, stdio: "ignore" });
    pid = child.pid as number;
    onTestFinished(() => void child.kill());
  }
  onTestFinished(() => rmSync(copies, { recursive: true, force: true }));
  const program = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  program("systemctl", `case "$*" in *MainPID*) echo ${pid} ;; *) echo "$*" >>"${log}" ;; esac`);
  program("systemd-run", `echo "both restart" >>"${log}"`);
  program("loginctl", "true");
  const { MEATSPACE_UNIT_DIR: _, DBUS_SESSION_BUS_ADDRESS: __, ...rest } = { DBUS_SESSION_BUS_ADDRESS: "", ...env };
  // Should one of them not be found, the real one has neither the real services' folder nor their bus.
  const own = {
    ...rest,
    HOME: home,
    XDG_RUNTIME_DIR: runtime,
    MEATSPACE_AGENTS_DIR: copies,
    PATH: `${bin}:${process.env.PATH}`,
  };
  const waits = join(runtime, "meatspace-agents/update-waits");
  return {
    run: (args: string[], more = {}) => spawnSync(script, args, { env: { ...own, ...more }, encoding: "utf8" }),
    /** Which services the last run restarted. */
    restarts: () => {
      const lines = readFileSync(log, "utf8").split("\n");
      rmSync(log);
      return lines.filter((l) => /restart/.test(l));
    },
    waits: () => existsSync(waits),
    versions: () => readdirSync(copies).sort(),
  };
}
const SERVER = "--user restart meatspace.service";

test("a new version of what runs the agents is put beside the one that runs, and waits", () => {
  const s = withSystemd({ protocol: 1 });
  expect(s.run(["check", "agents"]).status).toBe(1);
  const { status, stdout, stderr } = s.run(["apply", "service"]);
  expect(status, stderr).toBe(0);
  expect(stdout).toContain("takes over once none is at anything");
  expect(s.restarts()).toEqual([SERVER]);
  expect(s.waits()).toBe(true);
  expect(s.versions()).toHaveLength(2);
  expect(s.run(["check", "agents"])).toMatchObject({ status: 0, stdout: expect.stringContaining("at once: ") });

  // Another deploy meanwhile leaves it waiting, and --now doesn't.
  expect(s.run(["apply", "service"]).status).toBe(0);
  expect(s.restarts()).toEqual([SERVER]);
  expect(s.waits()).toBe(true);
  expect(s.run(["apply", "service"], { MEATSPACE_AGENTS_NOW: "yes" }).status).toBe(0);
  expect(s.restarts()).toEqual(["both restart"]);
}, 60_000);

test("it doesn't wait if the server can't talk to the one that runs, or none does", () => {
  const strange = withSystemd({ protocol: 1000 });
  expect(strange.run(["apply", "service"]).status).toBe(0);
  expect(strange.restarts()).toEqual(["both restart"]);
  expect(strange.waits()).toBe(false);
  const none = withSystemd();
  expect(none.run(["apply", "service"]).status).toBe(0);
  expect(none.restarts()).toEqual(["both restart"]);
  expect(none.waits()).toBe(false);
}, 60_000);

test("a version that doesn't start is never put in place", () => {
  const root = mkdtempSync(join(tmpdir(), "meatspace-pack-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const repo = resolve(import.meta.dirname, "..");
  for (const path of ["scripts/pack-holder.ts", "deploy/run.sh", "server/src/agents/holder/versions.ts"])
    cpSync(join(repo, path), join(root, path));
  writeFileSync(join(root, "package.json"), '{ "type": "module" }');
  mkdirSync(join(root, "server/dist/agents/holder"), { recursive: true });
  writeFileSync(join(root, "server/dist/agents/holder/main.js"), 'throw new Error("broken build")');
  const adapters = ["@agentclientprotocol/claude-agent-acp", "@agentclientprotocol/codex-acp"];
  for (const name of adapters) mkdirSync(join(root, "node_modules", name), { recursive: true });
  const packages = Object.fromEntries(adapters.map((name) => [`node_modules/${name}`, { version: "1" }]));
  writeFileSync(join(root, "package-lock.json"), JSON.stringify({ packages }));
  const copies = join(root, "copies");
  const made = spawnSync(process.execPath, [join(root, "scripts/pack-holder.ts"), "install", copies], {
    env,
    encoding: "utf8",
  });
  expect(made.status).toBe(1);
  expect(made.stderr).toMatch(/doesn't start: [\s\S]*broken build/);
  expect(readdirSync(copies).filter((name) => !name.endsWith(".new"))).toEqual([]);
});

// A change to one of these has the agents loaded anew, so what changes often stays out.
test("what runs the agents is made of few files, none of them the server's end", () => {
  const pack = resolve(import.meta.dirname, "../scripts/pack-holder.ts");
  const sources = execFileSync(process.execPath, [pack, "sources"], { encoding: "utf8" }).trim().split("\n");
  for (const source of sources) expect(existsSync(resolve(import.meta.dirname, "..", source)), source).toBe(true);
  expect(sources.filter((s) => s.startsWith("server/") && !s.startsWith("server/src/agents/holder/"))).toEqual([
    "server/src/agents/host-error.ts",
  ]);
  expect(sources.filter((s) => /\/(client|current-call)\.ts$/.test(s))).toEqual([]);
});

test("unknown steps are a usage error", () => {
  expect(run("steps").stdout).toContain("password\tuser\t");
  expect(run("check", "nope").status).toBe(2);
});
