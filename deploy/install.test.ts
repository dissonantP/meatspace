import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, onTestFinished, test } from "vitest";
// Read or run by path below: imported so that a change to one runs these (`vitest run --changed`).
import "./meatspace.service?raw";
import "./meatspace-agents.service?raw";
import "../install.sh?raw";
import "../scripts/pack-holder.ts?raw";
import "./run.sh?raw";
import "../server/src/agents/holder/versions.ts?raw";

const script = resolve(import.meta.dirname, "../install.sh");
const dir = mkdtempSync(join(tmpdir(), "meatspace-install-"));
// With MEATSPACE_UNIT_DIR set, install.sh writes the unit there and leaves systemctl alone.
// What runs the agents goes beside the repo's own packages, which it links: they're too much for a copy in /tmp.
const cache = resolve(import.meta.dirname, "../node_modules/.cache");
mkdirSync(cache, { recursive: true });
const agents = mkdtempSync(join(cache, "install-test-"));
// Settings of whoever runs the tests stay out.
const outer = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(MEATSPACE|MEATSTICK|XDG_CONFIG)_/.test(name)),
);
const env = {
  ...outer,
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

test("the service step renders the unit for the settings it's given", () => {
  const given = { MEATSPACE_HOST: "192.0.2.1", MEATSPACE_PORT: "9000", MEATSPACE_ALLOWED_SOURCE: "192.0.2.2" };
  const projects = join(dir, "work");
  const applied = spawnSync(script, ["apply", "service"], { env: { ...env, ...given, MEATSPACE_PROJECTS: projects } });
  expect(applied.status).toBe(0);
  const unit = readFileSync(join(dir, "meatspace.service"), "utf8");
  expect(unit).toContain("Environment=MEATSPACE_ADDR=192.0.2.1:9000\n");
  expect(unit).toContain("Environment=MEATSPACE_ALLOWED_SOURCE=192.0.2.2\n");
  expect(unit).toContain(`Environment=MEATSPACE_CONFIG=${join(dir, "config")}\n`);
  expect(unit).toContain(`Environment=MEATSPACE_PROJECTS=${projects}\n`);
  expect(unit).toContain(`Environment=MEATSPACE_NODE=${process.execPath}`);
  // Or one agent killed for memory would take the server and every other agent with it.
  expect(unit).toContain("\nOOMPolicy=continue\n");
  expect(unit).not.toMatch(/@[A-Z]+@/);
  expect(unit).toContain("run.sh --agents %t/meatspace-agents\n");
  const launcher = readFileSync(join(dir, "meatspace-link"), "utf8");
  expect(launcher).toContain(`MEATSPACE_NODE='${process.execPath}'; export MEATSPACE_NODE\n`);
  expect(launcher).toContain(`deploy/run.sh' link '${join(dir, "config", "peer.sock")}' "$@"\n`);
  expect(run("check", "service").status).toBe(0);
}, 60_000);

/** install.sh in a home of its own, with nothing set but where the unit goes. */
function bare(unit?: { name?: string; lines: string[] }) {
  const home = mkdtempSync(join(tmpdir(), "meatspace-settings-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const units = join(home, "units");
  mkdirSync(units);
  if (unit) writeFileSync(join(units, unit.name ?? "meatspace.service"), `[Service]\n${unit.lines.join("\n")}\n`);
  const own = { ...outer, HOME: home, MEATSPACE_UNIT_DIR: units };
  return {
    home,
    units,
    run: (args: string[], more = {}) => spawnSync(script, args, { env: { ...own, ...more }, encoding: "utf8" }),
    unit: () => readFileSync(join(units, "meatspace.service"), "utf8"),
  };
}

test("a fresh install listens on this machine only, in the usual folders", () => {
  const s = bare();
  const { status, stderr } = s.run(["apply", "service"]);
  expect(status, stderr).toBe(0);
  expect(s.unit()).toContain("Environment=MEATSPACE_ADDR=127.0.0.1:8095\n");
  expect(s.unit()).not.toContain("Environment=MEATSPACE_ALLOWED_SOURCE");
  expect(s.unit()).toContain(`Environment=MEATSPACE_CONFIG=${join(s.home, ".config/meatspace")}\n`);
  expect(s.unit()).toContain(`Environment=MEATSPACE_PROJECTS=${join(s.home, "Projects")}\n`);
}, 60_000);

test.each([
  ["a broken link", "/nowhere/meatspace.service"],
  ["masked", "/dev/null"],
])("a unit that is %s doesn't pass for none", (_, target) => {
  const s = bare();
  symlinkSync(target, join(s.units, "meatspace.service"));
  const { status, stderr } = s.run(["apply", "service"]);
  expect(status).toBe(1);
  expect(stderr).toContain("isn't a file");
});

test("there's no config folder to name before a service is installed", () => {
  expect(bare().run(["config-dir"])).toMatchObject({ status: 1, stdout: "" });
});

// The unit as it was before it named the projects folder.
const OLD = ["MEATSPACE_ADDR=192.0.2.1:9000", "MEATSPACE_ALLOWED_SOURCE=192.0.2.2", "MEATSPACE_CONFIG=/srv/config"];

test.each([
  ["", OLD],
  [" from before the rename", OLD.map((line) => line.replace("MEATSPACE", "MEATSTICK"))],
])(
  "an update keeps what an install%s has, the projects folder included",
  (label, lines) => {
    const name = label ? "meatstick.service" : "meatspace.service";
    const s = bare({ name, lines: lines.map((line) => `Environment=${line}`) });
    expect(s.run(["config-dir"]).stdout).toBe("/srv/config\n");
    const { status, stderr } = s.run(["apply", "service"]);
    expect(status, stderr).toBe(0);
    for (const line of OLD) expect(s.unit()).toContain(`Environment=${line}\n`);
    const projects = `Environment=MEATSPACE_PROJECTS=${join(s.home, "Desktop/Projects")}\n`;
    expect(s.unit()).toContain(projects);
    // Once more, from the unit it has just written: an empty variable changes nothing, and `none` removes it.
    expect(s.run(["apply", "service"], { MEATSPACE_ALLOWED_SOURCE: "" }).status).toBe(0);
    expect(s.unit()).toContain("Environment=MEATSPACE_ALLOWED_SOURCE=192.0.2.2\n");
    expect(s.run(["apply", "service"], { MEATSPACE_ALLOWED_SOURCE: "none" }).status).toBe(0);
    expect(s.unit()).toContain(projects);
    expect(s.unit()).not.toContain("Environment=MEATSPACE_ALLOWED_SOURCE");
  },
  60_000,
);

test.each([
  ["no config folder", OLD.slice(0, 2).map((line) => `Environment=${line}`)],
  ["a quoted value", [...OLD.slice(0, 2).map((line) => `Environment=${line}`), 'Environment="MEATSPACE_CONFIG=/a b"']],
  ["two settings on a line", [`Environment=${OLD[0]} ${OLD[1]}`, `Environment=${OLD[2]}`]],
])("an installed unit with %s stops it, and is left as it was", (_, lines) => {
  const s = bare({ lines });
  const before = s.unit();
  for (const args of [["config-dir"], ["apply", "build"], ["apply", "service"]]) {
    const { status, stderr } = s.run(args);
    expect(status).toBe(1);
    expect(stderr).toContain("can't tell what MEATSPACE_");
  }
  expect(s.run(["check", "service"]).status).toBe(75);
  expect(s.unit()).toBe(before);
});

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
  // `manager` holds the user manager's environment; without it, asking for that fails.
  program(
    "systemctl",
    `case "$*" in *MainPID*) echo ${pid} ;; *show-environment*) cat "${home}/manager" ;; *) echo "$*" >>"${log}" ;; esac`,
  );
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
    home,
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

test("an older unit's projects folder is what the user manager says, and without its answer nothing changes", () => {
  const s = withSystemd();
  const units = join(s.home, ".config/systemd/user");
  mkdirSync(units, { recursive: true });
  const unit = join(units, "meatspace.service");
  const before = "[Service]\nEnvironment=MEATSPACE_ADDR=192.0.2.1:9000\nEnvironment=MEATSPACE_CONFIG=/srv/config\n";
  writeFileSync(unit, before);
  expect(s.run(["apply", "service"], { MEATSPACE_CONFIG: "" })).toMatchObject({
    status: 1,
    stderr: expect.stringContaining("can't tell what MEATSPACE_PROJECTS"),
  });
  expect(readFileSync(unit, "utf8")).toBe(before);
  writeFileSync(join(s.home, "manager"), "LANG=C\nMEATSPACE_PROJECTS=/srv/projects\n");
  const { status, stderr } = s.run(["apply", "service"], { MEATSPACE_CONFIG: "" });
  expect(status, stderr).toBe(0);
  expect(readFileSync(unit, "utf8")).toContain("Environment=MEATSPACE_PROJECTS=/srv/projects\n");
}, 60_000);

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
    "server/src/lock.ts",
  ]);
  expect(sources.filter((s) => /\/(client|current-call)\.ts$/.test(s))).toEqual([]);
});

test("unknown steps are a usage error", () => {
  expect(run("steps").stdout).toContain("password\tuser\t");
  expect(run("check", "nope").status).toBe(2);
});
