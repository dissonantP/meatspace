import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadClientConfig } from "./config";
import { meatspaceFolder } from "./local-meatspace";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "lm-")));
test("a Meatspace is found by its service or its usual folder", () => {
  const home = temp();
  expect(meatspaceFolder(undefined, home, {})).toBeUndefined();
  const xdg = temp();
  mkdirSync(join(xdg, "meatspace"));
  writeFileSync(join(xdg, "meatspace", "settings.json"), "{}");
  expect(meatspaceFolder(undefined, home, { XDG_CONFIG_HOME: xdg })).toBe(join(xdg, "meatspace"));
  mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
  writeFileSync(join(home, ".config", "systemd", "user", "meatspace.service"), "Environment=MEATSPACE_CONFIG=/srv/m\n");
  expect(meatspaceFolder(undefined, home, {})).toBe("/srv/m");
});

test("installing the client where a Meatspace runs leaves Claude on its own login", () => {
  const setUp = (runsOne: boolean) => {
    const home = temp();
    const dir = join(home, "client");
    if (runsOne) {
      mkdirSync(join(home, ".config", "meatspace"), { recursive: true });
      writeFileSync(join(home, ".config", "meatspace", "settings.json"), "{}");
    }
    const main = join(import.meta.dirname, "main.ts");
    execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), main, "setup", "--claude-accounts"], {
      env: { PATH: process.env.PATH, HOME: home, MEATSPACE_CLIENT_DIR: dir },
    });
    return loadClientConfig(dir)?.claudeAccounts;
  };
  expect(setUp(false)).toBe(true);
  expect(setUp(true)).toBe(false);
  // It starts the client twice, which takes seconds on a busy machine.
}, 60_000);
