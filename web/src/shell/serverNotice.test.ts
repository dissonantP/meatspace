import { expect, test } from "vitest";
import { entryOf, IDLE_MS, noticeOf, safeToReload } from "./serverNotice";

test("the notice says what's most pressing", () => {
  const none = { restarting: false, restarted: false, lost: false };
  expect(noticeOf(none)).toBeUndefined();
  expect(noticeOf({ ...none, lost: true })).toMatch(/lost/);
  expect(noticeOf({ ...none, restarted: true, lost: true })).toBe("Meatspace restarted");
  expect(noticeOf({ restarting: true, restarted: false, lost: true })).toMatch(/restarting for a deploy/);
});

test("entryOf reads the entry script only, so preloads added later don't count, and differs between builds", () => {
  const page = (hash: string) =>
    `<script type="module" crossorigin src="/assets/index-${hash}.js"></script><link rel="modulepreload" href="/assets/x-${hash}.js">`;
  expect(entryOf(page("a1"))).toBe("/assets/index-a1.js");
  expect(entryOf(page("a1"))).not.toBe(entryOf(page("b2")));
  expect(entryOf("<h1>login</h1>")).toBeUndefined();
});

test("the page reloads only once typing has stopped and no dialog is open", () => {
  expect(safeToReload(IDLE_MS, 1, false)).toBe(false);
  expect(safeToReload(IDLE_MS + 1, 1, false)).toBe(true);
  expect(safeToReload(IDLE_MS * 9, 0, true)).toBe(false);
});
