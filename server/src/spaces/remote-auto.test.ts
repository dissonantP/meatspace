import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { FolderError } from "../agents/registry";
import { makeTestAgents } from "../agents/testing/fake";
import { commandWork } from "../hosts/work";
import { newSpaceSettings, SpaceDefaultsSetting } from "./defaults";
import { SpaceFolders } from "./folders";
import { SpaceStore } from "./store";

// Task 398: a new Auto space on another host gets its folder made there when its agent first starts.

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-398-"));
  const boxRoot = mkdtempSync(join(tmpdir(), "meatspace-398-box-"));
  const agents = makeTestAgents();
  const store = new SpaceStore(dir, () => newSpaceSettings(new SpaceDefaultsSetting(dir), agents.roles));
  const folders = new SpaceFolders(store, {
    attachments: join(dir, "att"),
    root: () => join(dir, "spaces"),
    resolveFolder: (p) => p,
    checkHost: () => {},
    // `env` stands in for a host's command prefix: it runs the script here.
    remote: () => ({ work: commandWork(["env"]), root: boxRoot }),
  });
  return { store, folders, boxRoot };
}

test("the first agent start makes an Auto folder on the remote host", async () => {
  const { store, folders, boxRoot } = setup();
  const space = await folders.create({ name: "New thing", settings: { host: "box", folder: { kind: "auto" } } });
  expect(space.settings.folder?.path).toBeUndefined();
  const path = await folders.agentFolder(space.id);
  expect(path.startsWith(boxRoot)).toBe(true);
  expect(existsSync(path)).toBe(true);
  expect(store.get(space.id).settings.folder).toEqual({ kind: "auto", path });
  // Later starts reuse it.
  expect(await folders.agentFolder(space.id)).toBe(path);
});

test("a local-only operation on a remote space still fails clearly", async () => {
  const { folders } = setup();
  const space = await folders.create({ name: "Other", settings: { host: "box" } });
  expect(() => folders.ensure(space.id)).toThrow(FolderError);
});
