import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadSettings } from "./settings";

const dir = () => mkdtempSync(join(tmpdir(), "meatspace-settings-"));

test("defaults without a settings file", () => {
  const settings = loadSettings(dir());
  expect(settings).toMatchObject({ sleepAfterMinutes: 30, checkEveryMinutes: 5 });
  expect(settings.summaries).toMatchObject({ model: "haiku", concurrency: 2 });
  expect(settings.summaries.command.slice(0, 2)).toEqual(["claude", "-p"]);
});

test("a settings file overrides some fields", () => {
  const d = dir();
  writeFileSync(join(d, "settings.json"), JSON.stringify({ sleepAfterMinutes: 2, summaries: { model: "sonnet" } }));
  const settings = loadSettings(d);
  expect(settings).toMatchObject({ sleepAfterMinutes: 2, checkEveryMinutes: 5 });
  expect(settings.summaries).toMatchObject({ model: "sonnet", timeoutSeconds: 120 });
});

test("an invalid value is refused", () => {
  const d = dir();
  writeFileSync(join(d, "settings.json"), JSON.stringify({ checkEveryMinutes: 0 }));
  expect(() => loadSettings(d)).toThrow();
  // Longer than setInterval can wait, which would make it run every millisecond.
  for (const checkEveryMinutes of [40_000, (2 ** 31 - 1) / 60_000]) {
    writeFileSync(join(d, "settings.json"), JSON.stringify({ checkEveryMinutes }));
    expect(() => loadSettings(d)).toThrow();
  }
});

test("a default host from before there was none is dropped, even one that's gone", () => {
  const d = dir();
  writeFileSync(join(d, "settings.json"), JSON.stringify({ spaceDefaults: { host: "gone", permissionMode: "plan" } }));
  expect(loadSettings(d).spaceDefaults).toEqual({
    agentCli: "claude",
    permissionMode: "plan",
    hearAboutSubspaces: { mode: "with-next-message" },
  });
});
