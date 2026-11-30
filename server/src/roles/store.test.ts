import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Role } from "@meatspace/shared";
import { expect, test } from "vitest";
import { BrokenRoleError, RoleExistsError, RoleNotFoundError, RoleStore, StaleRoleError } from "./store";

const store = () => {
  const config = mkdtempSync(join(tmpdir(), "meatspace-roles-"));
  return new RoleStore(join(config, "claude", "agents"), config);
};
const fields = { name: "Builder", description: "Builds", prompt: "You build." };

test("create, list, update and delete, with versions", () => {
  const roles = store();
  expect(roles.list()).toEqual([]);
  const created = roles.create({ id: "builder", ...fields });
  expect(created).toMatchObject({ id: "builder", ...fields });
  expect(statSync(join(roles.dir, "builder.md")).mode & 0o777).toBe(0o600);
  expect(roles.list()).toEqual([created]);

  const updated = roles.update("builder", created.version, { ...fields, model: "sonnet" });
  expect(updated.model).toBe("sonnet");
  expect(updated.version).not.toBe(created.version);
  // The version it loaded is stale now.
  expect(() => roles.update("builder", created.version, fields)).toThrow(StaleRoleError);
  expect(() => roles.delete("builder", created.version)).toThrow(StaleRoleError);

  roles.delete("builder", updated.version);
  expect(roles.list()).toEqual([]);
  expect(() => roles.delete("builder", updated.version)).toThrow(RoleNotFoundError);
  // No temp files are left behind, and the folder is owner-only.
  expect(readdirSync(roles.dir)).toEqual([]);
  expect(statSync(roles.dir).mode & 0o777).toBe(0o700);
});

test("create never overwrites", () => {
  const roles = store();
  roles.create({ id: "a", ...fields });
  expect(() => roles.create({ id: "a", ...fields, name: "Other" })).toThrow(RoleExistsError);
  expect(roles.load("a").name).toBe("Builder");
  expect(readdirSync(roles.dir)).toEqual(["a.md"]);
});

test("hand edits show up at once and change the version", () => {
  const roles = store();
  const created = roles.create({ id: "a", ...fields });
  const file = join(roles.dir, "a.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("You build.", "You build things."));
  const edited = roles.load("a");
  expect(edited.prompt).toBe("You build things.");
  expect(edited.version).not.toBe(created.version);
  expect(() => roles.update("a", created.version, fields)).toThrow(StaleRoleError);
});

test("a file that doesn't parse is listed with its error and can be overwritten", () => {
  const roles = store();
  mkdirSync(roles.dir, { recursive: true });
  writeFileSync(join(roles.dir, "broken.md"), "no frontmatter");
  writeFileSync(join(roles.dir, "Not An Id.md"), "---\nname: x\n---\n");
  writeFileSync(join(roles.dir, "notes.txt"), "ignored");
  mkdirSync(join(roles.dir, "folder.md"));
  roles.create({ id: "ok", ...fields });
  const [misnamed, broken, folder, ok] = roles.list();
  expect(folder).toMatchObject({ id: "folder", error: expect.stringContaining("can't read") });
  expect(misnamed).toMatchObject({ id: "Not An Id", error: expect.stringContaining("valid id") });
  expect(broken).toMatchObject({ id: "broken", error: expect.stringContaining("frontmatter") });
  expect((ok as Role).name).toBe("Builder");
  expect(() => roles.load("broken")).toThrow(BrokenRoleError);
  roles.update("broken", broken?.version ?? "", fields);
  expect(roles.load("broken").name).toBe("Builder");
});

test("ids that aren't file-name safe are never read", () => {
  const roles = store();
  expect(roles.get("../x")).toBeUndefined();
  expect(() => roles.load("../x")).toThrow(RoleNotFoundError);
});

test("the default role is a setting, not part of the file, and deleting it leaves no default", () => {
  const roles = store();
  const a = roles.create({ id: "a", ...fields });
  roles.create({ id: "b", ...fields });
  expect(roles.defaultId()).toBeUndefined();
  roles.setDefault("b");
  expect(roles.defaultId()).toBe("b");
  expect(roles.list().map((r) => "default" in r && r.default)).toEqual([false, true]);
  expect(roles.get("b")).toMatchObject({ default: true });
  // A session started from it records the role's file, not that it was the default.
  expect(roles.load("b")).not.toHaveProperty("default");
  // The file didn't change.
  expect(roles.get("b")?.version).toBe(roles.list()[1]?.version);
  expect(readFileSync(join(roles.dir, "b.md"), "utf8")).not.toContain("default");
  expect(() => roles.setDefault("missing")).toThrow(RoleNotFoundError);
  writeFileSync(join(roles.dir, "broken.md"), "no frontmatter");
  expect(() => roles.setDefault("broken")).toThrow(BrokenRoleError);
  expect(roles.defaultId()).toBe("b");

  roles.delete("a", a.version);
  expect(roles.defaultId()).toBe("b");
  roles.delete("b", roles.load("b").version);
  expect(roles.defaultId()).toBeUndefined();
});
