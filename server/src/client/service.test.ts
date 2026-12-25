import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { launchAgent, RELOAD, systemdUnit } from "./service";

const root = resolve(import.meta.dirname, "../../..");
const settings = {
  command: ["/home/a b/node", '/x/50% "$HOME"/main.js', "run"],
  env: { PATH: "/a & b:/50%/bin" },
  log: "/l",
};

test("the service's file keeps paths as they are, whatever is in them", () => {
  const unit = systemdUnit(settings);
  expect(unit).toContain('ExecStart="/home/a b/node" "/x/50%% \\"$$HOME\\"/main.js" "run"\n');
  expect(unit).toContain('Environment="PATH=/a & b:/50%%/bin"\n');
  expect(launchAgent(settings)).toContain("<key>PATH</key><string>/a &amp; b:/50%/bin</string>");
});

test.skipIf(spawnSync("systemd-analyze", ["--version"]).status !== 0)("systemd takes the unit", () => {
  const file = join(mkdtempSync(join(tmpdir(), "client-unit-")), "meatspace-client.service");
  writeFileSync(file, systemdUnit({ ...settings, command: [process.execPath, ...settings.command.slice(1)] }));
  const { status, stderr } = spawnSync("systemd-analyze", ["--user", "verify", file], { encoding: "utf8" });
  expect([status, stderr]).toEqual([0, ""]);
});

test("a machine's agent CLIs are the ones the server has", () => {
  const pins = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8")).dependencies;
  expect(pins("server/package.json")).toMatchObject(pins("deploy/client/package.json"));
});

test("the install script reads as sh, and refuses root, and a server it can't trust, before doing anything", () => {
  const script = join(root, "deploy/client/install.sh");
  execFileSync("sh", ["-n", script]);
  const home = mkdtempSync(join(tmpdir(), "client-home-"));
  const run = (...args: string[]) =>
    spawnSync("sh", [script, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } });
  expect(run().stderr).toContain("Give the server's address");
  expect(run("http://example.com").stderr).toContain("Give the server's address");
  expect(execFileSync("ls", ["-A", home]).toString()).toBe("");
});

test("on a Mac the new service is loaded once the old one is gone, and again if macOS isn't ready", () => {
  const bin = mkdtempSync(join(tmpdir(), "launchctl-"));
  const log = join(bin, "log");
  // Still there the first time it's asked about, and the first load fails, as macOS does.
  const fake = `#!/bin/sh
echo "$*" >> '${log}'
calls() { grep -c "^$1" '${log}'; }
case $1 in print) [ "$(calls print)" -lt 2 ] ;; bootstrap) [ "$(calls bootstrap)" -ge 2 ] ;; esac`;
  writeFileSync(join(bin, "launchctl"), fake);
  chmodSync(join(bin, "launchctl"), 0o755);
  const { status } = spawnSync("sh", ["-c", RELOAD, "gui/501", "the.label", "/a b.plist"], {
    env: { PATH: `${bin}:${process.env.PATH}` },
  });
  expect(status).toBe(0);
  expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
    "bootout gui/501/the.label",
    "print gui/501/the.label",
    "print gui/501/the.label",
    "bootstrap gui/501 /a b.plist",
    "bootstrap gui/501 /a b.plist",
  ]);
});
