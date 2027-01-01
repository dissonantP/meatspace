import { createHash } from "node:crypto";
import { LINK_LEVEL, ROUTES as LINK_ROUTES, LinkSync, LinkSynced } from "@meatspace/shared";
import { expect, test } from "vitest";
import { linkRoutes } from "../net/link-socket";
import { behind, levelSaid } from "./level";

test("what can be asked over a link changes only with its level", () => {
  const asks = [
    ...linkRoutes({} as never, () => "").routes.map((r) => `${r.method} ${r.path}`),
    ...LINK_ROUTES.map(([method, path]) => `${method} ${path}`),
    ...Object.keys(LinkSync.shape),
    ...Object.keys(LinkSynced.shape),
  ];
  const hash = createHash("sha256")
    .update([...new Set(asks)].sort().join("\n"))
    .digest("hex")
    .slice(0, 16);
  // If the other side needs this change for something to work, raise LINK_LEVEL (shared/src/linked.ts). Then put
  // the new pair here.
  expect([LINK_LEVEL, hash]).toEqual([2, "601790e906cdbf9c"]);
});

test("a release from before levels is level with this one only if it takes workers", () => {
  expect(levelSaid({ level: 7, workers: true })).toBe(7);
  expect(levelSaid({ workers: false })).toBe(1);
  expect(levelSaid({})).toBe(0);
  expect([behind(0), behind(LINK_LEVEL), behind(LINK_LEVEL + 1)]).toEqual(["them", undefined, "us"]);
});
