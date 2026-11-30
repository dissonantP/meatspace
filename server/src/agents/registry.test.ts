import { mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { FolderError, Registry, resolveWorkingFolder } from "./registry";

const tmp = () => mkdtempSync(join(tmpdir(), "meatspace-registry-"));

describe("Registry", () => {
  const record = { id: "s1", cwd: "/x", title: "x", createdAt: new Date().toISOString() };

  test("persists records across instances", () => {
    const dir = tmp();
    new Registry(dir).add(record);
    const again = new Registry(dir);
    expect(again.list()).toEqual([record]);
    again.update("s1", { title: "renamed" });
    expect(new Registry(dir).get("s1")?.title).toBe("renamed");
  });

  test("writes atomically, leaving no temp file", () => {
    const dir = tmp();
    new Registry(dir).add(record);
    expect(JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8"))).toEqual([record]);
    expect(() => readFileSync(join(dir, "sessions.json.tmp"))).toThrow();
    expect(statSync(join(dir, "sessions.json")).mode & 0o777).toBe(0o600);
  });

  test("starts empty without a file", () => {
    expect(new Registry(tmp()).list()).toEqual([]);
  });
});

describe("resolveWorkingFolder", () => {
  const root = tmp();
  const inside = join(root, "project");
  mkdirSync(inside);
  const outside = tmp();

  test("accepts the root and folders under it, by realpath", () => {
    expect(resolveWorkingFolder(inside, [root])).toBe(inside);
    expect(resolveWorkingFolder(root, [root])).toBe(root);
    expect(resolveWorkingFolder(join(inside, ".."), [root])).toBe(root);
  });

  test("rejects folders outside, including via .. and symlinks", () => {
    expect(() => resolveWorkingFolder(outside, [root])).toThrow(FolderError);
    expect(() => resolveWorkingFolder(join(root, ".."), [root])).toThrow(FolderError);
    const link = join(root, "escape");
    symlinkSync(outside, link);
    expect(() => resolveWorkingFolder(link, [root])).toThrow(FolderError);
  });

  test("rejects a sibling whose name starts with the root's", () => {
    const sibling = `${root}-other`;
    mkdirSync(sibling);
    expect(() => resolveWorkingFolder(sibling, [root])).toThrow(FolderError);
  });

  test("rejects missing folders and files", () => {
    expect(() => resolveWorkingFolder(join(root, "nope"), [root])).toThrow(FolderError);
    const file = join(root, "file");
    writeFileSync(file, "");
    expect(() => resolveWorkingFolder(file, [root])).toThrow(FolderError);
  });
});
