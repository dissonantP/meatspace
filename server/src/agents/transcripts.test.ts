import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { copyTranscript } from "./transcripts";

test("a transcript is copied to the new folder's project, with its session folder, and kept in the old one", () => {
  const projects = mkdtempSync(join(tmpdir(), "projects-"));
  const old = join(projects, "-old-space");
  mkdirSync(join(old, "s1"), { recursive: true });
  writeFileSync(join(old, "s1.jsonl"), "chat");
  writeFileSync(join(old, "s1", "note"), "n");
  copyTranscript(projects, "s1", "/old/space", "/new/infra_x");
  const target = join(projects, "-new-infra-x");
  expect(readFileSync(join(target, "s1.jsonl"), "utf8")).toBe("chat");
  expect(existsSync(join(target, "s1", "note"))).toBe(true);
  expect(existsSync(join(old, "s1.jsonl"))).toBe(true);
});

test("nothing is copied without a transcript, and one already in the new folder is kept", () => {
  const projects = mkdtempSync(join(tmpdir(), "projects-"));
  copyTranscript(projects, "s1", "/old", "/new");
  expect(existsSync(join(projects, "-new"))).toBe(false);
  mkdirSync(join(projects, "-old"));
  mkdirSync(join(projects, "-new"));
  writeFileSync(join(projects, "-old", "s1.jsonl"), "old");
  writeFileSync(join(projects, "-new", "s1.jsonl"), "newer");
  copyTranscript(projects, "s1", "/old", "/new");
  expect(readFileSync(join(projects, "-new", "s1.jsonl"), "utf8")).toBe("newer");
});
