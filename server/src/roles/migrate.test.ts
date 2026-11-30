import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { migrateRoles } from "./migrate";

const dirs = () => {
  const root = mkdtempSync(join(tmpdir(), "meatspace-migrate-"));
  return { old: join(root, "config", "agents"), dir: join(root, "claude", "agents") };
};

test("old roles move to the Claude agents folder once, never overwriting a Claude agent", () => {
  const { old, dir } = dirs();
  mkdirSync(old, { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(old, "builder.md"), "---\nname: builder\n---\nOld builder.\n");
  writeFileSync(join(old, "qa.md"), "---\nname: qa\n---\nOld QA.\n");
  writeFileSync(join(old, "notes.txt"), "not a role");
  mkdirSync(join(old, "folder.md"));
  writeFileSync(join(dir, "qa.md"), "---\nname: qa\n---\nClaude's QA.\n");

  expect(migrateRoles(old, dir)).toEqual({ moved: ["builder.md"], clashes: ["qa.md"] });
  expect(readFileSync(join(dir, "builder.md"), "utf8")).toContain("Old builder.");
  expect(readFileSync(join(dir, "qa.md"), "utf8")).toContain("Claude's QA.");
  // The clash stays in the old folder; the moved role is gone from it, so it's never copied again.
  expect(readdirSync(old).sort()).toEqual(["folder.md", "notes.txt", "qa.md"]);
  expect(migrateRoles(old, dir)).toEqual({ moved: [], clashes: ["qa.md"] });
});

test("no old folder is nothing to do", () => {
  const { old, dir } = dirs();
  expect(migrateRoles(old, dir)).toEqual({ moved: [], clashes: [] });
});
