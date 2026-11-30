import { expect, test } from "vitest";
import { wikiLinksInMarkdown } from "./wiki";

test("links are found outside frontmatter and code, each with where its target is written", () => {
  const text = "---\nup: [[front]]\n---\nSee [[a/b|B]] and `[[code]]`.\n```\n[[fenced]]\n```\n[[ c#h ]]";
  const links = wikiLinksInMarkdown(text);
  expect(links.map((l) => l.target)).toEqual(["a/b", "c"]);
  expect(links.map((l) => text.slice(l.start, l.end))).toEqual(["a/b", " c"]);
});
