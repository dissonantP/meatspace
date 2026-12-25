import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CreateSpaceRequest, HOME_SPACE_ID } from "@meatspace/shared";
import { expect, test } from "vitest";
import { RoleStore } from "../roles/store";
import { newSpaceSettings, putHomeOnReadyCli, SpaceDefaultsSetting } from "./defaults";
import { SpaceStore } from "./store";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "defaults-"));
  const defaults = new SpaceDefaultsSetting(dir);
  defaults.set({ agentCli: "claude", permissionMode: "default", model: "opus", hearAboutSubspaces: { mode: "never" } });
  const roles = new RoleStore(join(dir, "agents"), dir);
  return { defaults, roles, spaces: new SpaceStore(dir, () => newSpaceSettings(defaults, roles)) };
}

test("a new space takes the defaults while their CLI is ready, or none is known to be", () => {
  const { defaults, roles } = setup();
  for (const ready of [[], ["claude"], ["claude", "codex"]] as const)
    expect(newSpaceSettings(defaults, roles, [...ready])).toMatchObject({ agentCli: "claude", model: "opus" });
});

test("with only another CLI ready, a new space starts on it, without the default CLI's model", () => {
  const { defaults, roles } = setup();
  const settings = newSpaceSettings(defaults, roles, ["codex"]);
  expect(settings.agentCli).toBe("codex");
  expect(settings).not.toHaveProperty("model");
});

test("first run puts Home on the CLI that's ready", () => {
  const { spaces } = setup();
  putHomeOnReadyCli(spaces, ["claude", "codex"]);
  expect(spaces.get(HOME_SPACE_ID).settings.agentCli).toBe("claude");
  putHomeOnReadyCli(spaces, ["codex"]);
  expect(spaces.get(HOME_SPACE_ID).settings).toMatchObject({ agentCli: "codex" });
  expect(spaces.get(HOME_SPACE_ID).settings).not.toHaveProperty("model");
});

test("what's ready is looked up for the host the new space is on", () => {
  const { defaults, roles } = setup();
  const dir = mkdtempSync(join(tmpdir(), "defaults-hosts-"));
  const spaces = new SpaceStore(dir, (host = "local") =>
    newSpaceSettings(defaults, roles, host === "local" ? ["codex"] : []),
  );
  const made = (host?: string) =>
    spaces.withDefaults<CreateSpaceRequest>({
      name: "a",
      parentId: HOME_SPACE_ID,
      settings: host ? { host } : undefined,
    }).settings;
  expect(made()?.agentCli).toBe("codex");
  expect(made("other-host")?.agentCli).toBe("claude");
});
