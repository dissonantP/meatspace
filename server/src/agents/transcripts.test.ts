import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { copyTranscript, readNotices, startedIn, writeMovedTranscript } from "./transcripts";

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

test("a transcript for another machine names the folders there, and says all else as it was", async () => {
  const projects = mkdtempSync(join(tmpdir(), "projects-"));
  mkdirSync(join(projects, "-old", "s1", "subagents"), { recursive: true });
  // Longer than a chunk of the file, and with a character that ends a line for some.
  const text = `\u2028${"é".repeat(100_000)}\u2029`;
  const lines = (at: string) => [
    JSON.stringify({ cwd: at, text }),
    "",
    JSON.stringify({ cwd: `${at}/web`, text: '"cwd":"/old"' }),
    JSON.stringify({ text }),
    '{"cwd":"/old","cut of',
  ];
  writeFileSync(join(projects, "-old", "s1.jsonl"), lines("/old").join("\n"));
  writeFileSync(join(projects, "-old", "s1", "subagents", "a.jsonl"), `${lines("/old")[0]}\n`);
  const out = join(projects, "out");
  await writeMovedTranscript(projects, "s1", { from: "/old", to: "/new", out });
  expect(readFileSync(join(out, "s1.jsonl"), "utf8")).toBe(`${lines("/new").join("\n")}\n`);
  expect(readFileSync(join(out, "s1", "subagents", "a.jsonl"), "utf8")).toBe(`${lines("/new")[0]}\n`);
});

test("a transcript is read in pieces: notices across them, only whole lines, and then what was added", async () => {
  const projects = mkdtempSync(join(tmpdir(), "projects-"));
  mkdirSync(join(projects, "-old"));
  const file = join(projects, "-old", "s1.jsonl");
  const notice = (id: string) => `<task-notification>${id}</task-notification>`;
  const long = "é".repeat(700_000);
  writeFileSync(file, `{"text":"${long}"}\n{"cwd":"/old","text":"${long}${notice("a")}"}\n{"text":"${notice("b")}`);
  expect(startedIn(file)).toBe("/old");
  expect(await readNotices(projects, "s1")).toBe(notice("a"));
  appendFileSync(file, `"}\n{"text":"${notice("c")}"}\n`);
  expect(await Promise.all([readNotices(projects, "s1"), readNotices(projects, "s1")])).toEqual(
    Array(2).fill([notice("a"), notice("b"), notice("c")].join("\n")),
  );
  writeFileSync(file, `{"text":"${notice("d")}"}\n`);
  expect(await readNotices(projects, "s1")).toBe(notice("d"));
  expect(await readNotices(projects, "none")).toBe("");
});
