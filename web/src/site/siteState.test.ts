import { expect, test } from "vitest";
import { startOf } from "./siteState";

test("a link's page opens over where the site was left, without its scroll", () => {
  const saved = { folder: "site", page: "two.html", scroll: 40 };
  expect(startOf(saved, "three.html#top")).toEqual({ page: "three.html#top" });
  expect(startOf(saved, "two.html")).toEqual({ page: "two.html" });
  expect(startOf(saved, undefined)).toEqual({ page: "two.html", scroll: 40 });
  expect(startOf(undefined, undefined)).toEqual({ page: "" });
});
