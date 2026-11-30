import { expect, test } from "vitest";
import { linkChoices, matchDocs } from "./useWikiLinks";

const index = [
  { id: "b", name: "Beta", path: "Work/Beta", docs: ["plan"] },
  { id: "a", name: "Alpha", path: "Alpha", docs: ["notes/canvas plan", "Canvas", "a/plans", "x"] },
];

test("a doc's own space's docs come first, and another space's are linked by its path", () => {
  expect(linkChoices(index, "a").map((c) => c.text)).toEqual([
    "notes/canvas plan",
    "Canvas",
    "a/plans",
    "x",
    "Work/Beta:plan",
  ]);
});

test("docs whose own name starts with what's typed come first", () => {
  const texts = (q: string) => matchDocs(linkChoices(index, "a"), q).map((c) => c.text);
  expect(texts("plan")).toEqual(["a/plans", "Work/Beta:plan", "notes/canvas plan"]);
  expect(texts("beta")).toEqual(["Work/Beta:plan"]);
  expect(texts("alpha:can")).toEqual(["notes/canvas plan", "Canvas"]);
});
