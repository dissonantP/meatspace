import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";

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

// A deploy waits for the agents whenever one of these changes, so what changes often stays out.
test("what runs the agents is made of few files, none of them the server's end", () => {
  const sources = readFileSync(resolve(import.meta.dirname, "../server/dist/agents/sources"), "utf8")
    .trim()
    .split("\n");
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
