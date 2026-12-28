import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { localFiles } from "../spaces/space-files";
import { siteMoveLines } from "./move-lines";

const lines = (files: Record<string, string>) => {
  const root = mkdtempSync(join(tmpdir(), "meatspace-lines-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, "site", name)), { recursive: true });
    writeFileSync(join(root, "site", name), text);
  }
  return siteMoveLines(localFiles(root), "site", "box");
};

test("a Site that only messages its agent and keeps things in the browser needs no word", async () => {
  expect(
    await lines({
      "index.html": `<script>localStorage.tab; fetch("handlers/say"); fetch("https://example.com/api/x")</script>`,
      "notes.md": `"/api/spaces"`,
    }),
  ).toEqual([]);
});

test("one with the chat built in says that window won't work, also from a sub-page", async () => {
  const said = await lines({ "a/b.js": 'frame.src = "/s/" + space + "?embed=1";' });
  expect(said).toEqual([expect.stringContaining("chat window built in")]);
});

test("one that uses Meatspace in other ways is told of each", async () => {
  const said = await lines({
    "index.html": `<a href="/s/abc">chat</a><script>fetch('/api/spaces'); indexedDB.open("x")</script>`,
    "commands.json": "{}",
  });
  expect(said).toEqual([
    expect.stringContaining("own data"),
    expect.stringContaining("links"),
    expect.stringContaining("save things"),
    "This Site's commands only work if the programs they use are on box.",
  ]);
});

test("back on Meatspace's machine only what the commands need is said", async () => {
  const root = mkdtempSync(join(tmpdir(), "meatspace-lines-"));
  writeFileSync(join(root, "index.html"), `<iframe src="/s/x?embed=1"></iframe><script>fetch('/api/spaces')</script>`);
  expect(await siteMoveLines(localFiles(root), ".", "local")).toEqual([]);
});
