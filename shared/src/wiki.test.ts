import { expect, test } from "vitest";
import { resolveWikiLink, wikiLinksInText, wikiTarget } from "./wiki";

test("a link's target drops its label, header, position and a leading slash", () => {
  expect(wikiTarget("notes/plan|the plan")).toBe("notes/plan");
  expect(wikiTarget("/plan#Goals")).toBe("plan");
  expect(wikiTarget("plan@12")).toBe("plan");
});

test("a link leads to the doc with its path, else the first doc with its name", () => {
  const docs = ["a/plan", "b/plan", "plan2", "notes/x"];
  expect(resolveWikiLink("notes/x", docs)).toBe("notes/x");
  expect(resolveWikiLink("plan", docs)).toBe("a/plan");
  expect(resolveWikiLink("plan", [...docs, "plan"])).toBe("plan");
  expect(resolveWikiLink("c/plan", docs)).toBeUndefined();
  expect(resolveWikiLink("lan", docs)).toBeUndefined();
});

test("links are found in text with where they are", () => {
  expect(wikiLinksInText("see [[a|A]] and [[ ]] and [[b]]")).toEqual([
    { start: 4, end: 11, inner: "a|A", target: "a" },
    { start: 26, end: 31, inner: "b", target: "b" },
  ]);
});
