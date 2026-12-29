import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { CLAUDE_WRITER_COMMAND } from "../background/run";
import { dropRefused, refused } from "./refused";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "meatspace-refused-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const BAD = "I can't write this briefing from here. I have no tools to read or write files.";
const put = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value));
const get = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));

test("tells a refusal to write from a summary", () => {
  expect(refused(BAD)).toBe(true);
  expect(refused("I can’t write the summary from this log alone: the log is cut off partway")).toBe(true);
  expect(refused("### Agent a, in this space\nFine.\n\n### Space T\nI cannot summarize this log.")).toBe(true);
  expect(refused("The agent fixed the build. It said I can't access the log file.".padStart(200, "x"))).toBe(false);
  expect(refused("I worked on the site and the printer.")).toBe(false);
  expect(refused(undefined)).toBe(false);
});

test("the stored ones go, once, with the summaries combined from them", () => {
  put("summaries.json", {
    "session:a": { version: "1", text: BAD },
    "session:b": { version: "1", text: "Fine." },
    "space:s": { version: "1", text: "Combined." },
    "space:other": { version: "1", text: "Fine." },
  });
  put("space-descriptions.json", { s: { text: BAD, hosts: [] }, t: BAD, u: "A space." });
  put("space-summaries.json", { s: { cursor: { pos: 1 }, last: { text: BAD } } });
  put("rollups.json", { s: { cut: {}, chunks: [{ to: 1, text: BAD, changes: [] }] } });
  put("daily.json", { days: { "2026-12-26": { you: "Fine.", agents: BAD } } });
  dropRefused(
    dir,
    () => ["s"],
    () => [],
  );
  expect(Object.keys(get("summaries.json"))).toEqual(["session:b", "space:other"]);
  expect(get("space-descriptions.json")).toEqual({ u: "A space." });
  expect(get("space-summaries.json")).toEqual({ s: { cursor: { pos: 1 } } });
  expect(get("rollups.json").s.chunks).toEqual([{ to: 1, changes: [], error: "it couldn't be written" }]);
  expect(get("daily.json").days["2026-12-26"]).toEqual({ you: "Fine." });
  // A refusal written again stays.
  put("space-descriptions.json", { t: BAD });
  dropRefused(
    dir,
    () => [],
    () => [],
  );
  expect(get("space-descriptions.json")).toEqual({ t: BAD });
  // What went is kept, to be put back if it wasn't one.
  expect(get("refused-texts-dropped")).toContainEqual({ file: "daily.json", key: "agents", was: BAD });
});

test("the writer has its own system prompt and nothing to use", () => {
  const command = CLAUDE_WRITER_COMMAND.join(" ");
  expect(command).toContain("--system-prompt You write texts");
  expect(command).toContain("--tools  --strict-mcp-config");
});
