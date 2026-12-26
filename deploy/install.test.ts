import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

const script = resolve(import.meta.dirname, "../install.sh");
const dir = mkdtempSync(join(tmpdir(), "meatspace-install-"));
// With MEATSPACE_UNIT_DIR set, install.sh writes the unit there and leaves systemctl alone.
const env = {
  ...process.env,
  MEATSPACE_UNIT_DIR: dir,
  MEATSPACE_CONFIG: join(dir, "config"),
  MEATSPACE_NODE: process.execPath,
};
const run = (...args: string[]) => spawnSync(script, args, { env, encoding: "utf8" });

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
  expect(run("check", "service").status).toBe(0);
});

test("unknown steps are a usage error", () => {
  expect(run("steps").stdout).toContain("password\tuser\t");
  expect(run("check", "nope").status).toBe(2);
});
