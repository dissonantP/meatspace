import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { agentsUnit, launchAgent, RELOAD, servicePath, shellEnv, systemdUnit } from "./service";
// Read or run by path below: imported so that a change to one runs these (`vitest run --changed`).
import "../../../deploy/client/install.sh?raw";
import "../../../deploy/client/package.json?raw";
import "../../package.json?raw";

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

test.skipIf(spawnSync("systemd-analyze", ["--version"]).status !== 0)("systemd takes the units", () => {
  const file = join(mkdtempSync(join(tmpdir(), "client-unit-")), "meatspace-client.service");
  const runs = { ...settings, command: [process.execPath, ...settings.command.slice(1)] };
  for (const unit of [systemdUnit(runs), agentsUnit(runs, "/a b/50%/main.js")]) {
    writeFileSync(file, unit);
    const { status, stderr } = spawnSync("systemd-analyze", ["--user", "verify", file], { encoding: "utf8" });
    expect([status, stderr]).toEqual([0, ""]);
  }
});

test("a machine's agent CLIs are the ones the server has", () => {
  const pins = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8")).dependencies;
  expect(pins("server/package.json")).toMatchObject(pins("deploy/client/package.json"));
});

test("the install script reads as sh, and refuses root and a folder that isn't there before doing anything", () => {
  const script = join(root, "deploy/client/install.sh");
  execFileSync("sh", ["-n", script]);
  const home = mkdtempSync(join(tmpdir(), "client-home-"));
  const run = (...args: string[]) =>
    spawnSync("sh", ["-s", "--", ...args], {
      encoding: "utf8",
      input: readFileSync(script),
      env: { PATH: process.env.PATH, HOME: home },
    });
  expect(run("--folder", "~/nope").stderr).toContain(`There's no folder ${home}/nope here`);
  expect(execFileSync("ls", ["-A", home]).toString()).toBe("");
});

test("the service gets what the user's own shell has set, past what that shell prints itself", () => {
  const dir = mkdtempSync(join(tmpdir(), "client-shell-"));
  const shell = join(dir, "shell");
  writeFileSync(
    shell,
    `#!/bin/sh\necho "Welcome, PATH=/not-this"\nexport PATH="/theirs:$PATH" CLAUDE_CONFIG_DIR=/their/claude\nshift\neval "$1"\n`,
  );
  chmodSync(shell, 0o755);
  const theirs = shellEnv(shell);
  expect(theirs.CLAUDE_CONFIG_DIR).toBe("/their/claude");
  const path = servicePath(theirs, "/own/bin").split(":");
  expect([path[0], path.at(-1), new Set(path).size]).toEqual(["/theirs", "/own/bin", path.length]);
  // One that can't be asked.
  expect(shellEnv(join(dir, "none"))).toEqual({});
  expect(servicePath({}, "/own/bin")).toContain("/usr/bin");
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
