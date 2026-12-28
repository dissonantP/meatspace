import { expect, test, vi } from "vitest";
import { unstored } from "../ui/autosave";
import { entryOf, holdsText, IDLE_MS, noticeOf, reloadIfNewBuild, safeToReload } from "./serverNotice";

test("the notice says what's most pressing", () => {
  const none = { restarting: false, restarted: false, lost: false };
  expect(noticeOf(none)).toBeUndefined();
  expect(noticeOf({ ...none, lost: true })).toEqual({ text: expect.stringMatching(/lost/), lost: true });
  expect(noticeOf({ ...none, restarted: true, lost: true })).toEqual({ text: "Meatspace restarted" });
  expect(noticeOf({ ...none, stale: true })).toEqual({ text: expect.stringMatching(/new version/), reload: true });
  const waiting = { until: 0, working: [{ spaceId: "a", name: "A" }] };
  expect(noticeOf({ ...none, waiting })).toBe(waiting);
  expect(noticeOf({ ...none, waiting: { until: 0, working: [] } })).toEqual({
    text: expect.stringMatching(/about to restart/),
  });
  expect(noticeOf({ ...none, restarting: true, lost: true, waiting })).toEqual({
    text: expect.stringMatching(/restarting for a deploy/),
  });
});

test("a server on hold is told last, and only while nothing else is up", () => {
  const none = { restarting: false, restarted: false, lost: false, onHold: true };
  expect(noticeOf(none)).toMatchObject({ text: expect.stringMatching(/On hold/), hold: true });
  expect(noticeOf({ ...none, restarted: true })).toMatchObject({ text: "Meatspace restarted" });
  expect(noticeOf({ ...none, lost: true })).toMatchObject({ lost: true });
  expect(noticeOf({ ...none, waiting: { until: 1, working: [] } })).toMatchObject({
    text: expect.stringMatching(/about to restart/),
  });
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
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => undefined });
  vi.stubGlobal("document", {
    querySelectorAll: () => [],
    querySelector: (q: string) => (q.startsWith("script") ? { getAttribute: () => "/assets/index-a1.js" } : null),
  });
  await reloadIfNewBuild();
  await vi.advanceTimersByTimeAsync(2 * IDLE_MS);
  expect(fetched).toHaveBeenCalledTimes(3);
  expect(reload).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("an edit not yet saved and a changed Site frame count as something a reload would lose", async () => {
  const frames: unknown[] = [];
  vi.stubGlobal("document", { querySelectorAll: () => frames });
  expect(await holdsText()).toBe(false);
  const saver = {};
  unstored.add(saver);
  expect(await holdsText()).toBe(true);
  unstored.delete(saver);
  const field = { type: "text", value: "", defaultValue: "" };
  frames.push({ contentDocument: { querySelectorAll: () => [field] } });
  expect(await holdsText()).toBe(false);
  field.value = "hi";
  expect(await holdsText()).toBe(true);
  vi.unstubAllGlobals();
});

test("a frame that can't be looked into is asked, and one that doesn't answer counts as holding text", async () => {
  const frame = (answer?: boolean) => ({
    contentDocument: null,
    contentWindow: {
      postMessage: (_: string, __: string, [port]: MessagePort[]) => answer !== undefined && port?.postMessage(answer),
    },
  });
  const frames = [frame()];
  const page = { querySelectorAll: () => frames, activeElement: null as unknown };
  vi.stubGlobal("document", page);
  // Never had the focus, so there's nothing to ask about.
  expect(await holdsText()).toBe(false);
  const enter = (entered: ReturnType<typeof frame>) => {
    frames[0] = entered;
    page.activeElement = Object.assign(entered, { tagName: "IFRAME" });
  };
  enter(frame(false));
  expect(await holdsText()).toBe(false);
  enter(frame(true));
  expect(await holdsText()).toBe(true);
  enter(frame());
  expect(await holdsText()).toBe(true);
  vi.unstubAllGlobals();
});
