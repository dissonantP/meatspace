import { expect, test, vi } from "vitest";
import { entryOf, IDLE_MS, noticeOf, reloadIfNewBuild, safeToReload } from "./serverNotice";

test("the notice says what's most pressing", () => {
  const none = { restarting: false, restarted: false, lost: false, waiting: false };
  expect(noticeOf(none)).toBeUndefined();
  expect(noticeOf({ ...none, lost: true })).toMatch(/lost/);
  expect(noticeOf({ ...none, restarted: true, lost: true })).toBe("Meatspace restarted");
  expect(noticeOf({ ...none, waiting: true })).toMatch(/once the agents finish/);
  expect(noticeOf({ ...none, restarting: true, lost: true, waiting: true })).toMatch(/restarting for a deploy/);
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

test("a failed read of the page is tried again until it shows the new build, then the page reloads", async () => {
  vi.useFakeTimers();
  const reload = vi.fn();
  const fetched = vi
    .fn()
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
    .mockImplementation(async () => new Response('<script type="module" src="/assets/index-b2.js"></script>'));
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("location", { reload });
  vi.stubGlobal("document", {
    querySelector: (q: string) => (q.startsWith("script") ? { getAttribute: () => "/assets/index-a1.js" } : null),
  });
  await reloadIfNewBuild();
  await vi.advanceTimersByTimeAsync(2 * IDLE_MS);
  expect(fetched).toHaveBeenCalledTimes(3);
  expect(reload).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
