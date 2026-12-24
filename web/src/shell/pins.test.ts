import { expect, test } from "vitest";
import type { Space } from "../spaces/spaces";
import { type Pin, pinLabel, shownPins } from "./pins";

const space = (id: string, name: string, extra: Partial<Space> = {}) => ({ id, name, ...extra }) as Space;
const all = [
  space("p", "Money", { siteFolder: "site" }),
  space("a", "Reports", { siteFolder: "site", parent: "p" }),
  space("b", "Reports"),
];
const spaces = { space: (id?: string) => all.find((s) => s.id === id) };
const pin = (id: string, tab: Pin["tab"]) => ({ space: id, tab });

test("a pin shows while its space is there, and a Site pin while that has a site", () => {
  const pins = [pin("b", "files"), pin("gone", "chat"), pin("b", "site"), pin("p", "site")];
  expect(shownPins(pins, spaces).map((p) => p.pin)).toEqual([pin("b", "files"), pin("p", "site")]);
});

test("two spaces with the same name are told apart by their parent; one space's two pins aren't", () => {
  const pinned = shownPins([pin("a", "site"), pin("b", "chat"), pin("p", "site"), pin("p", "chat")], spaces);
  expect(pinned.map((p) => pinLabel(p, pinned, spaces))).toEqual(["Money / Reports", "Reports", "Money", "Money"]);
});
