import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Autosaver, RETRY_MS, type SaveState } from "./autosaver";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** An autosaver whose saves wait until `finish` is called, recording what was saved and its last state. */
function make() {
  const saved: string[] = [];
  const done: (() => void)[] = [];
  const fail: ((e: Error) => void)[] = [];
  let state: SaveState = { saving: false };
  const saver = new Autosaver<string>(
    (v) =>
      new Promise<void>((resolve, reject) => {
        saved.push(v);
        done.push(resolve);
        fail.push(reject);
      }),
    (s) => {
      state = s;
    },
    100,
  );
  saver.reset("a");
  const finish = async () => {
    done.shift()?.();
    fail.shift();
    await vi.runAllTimersAsync();
  };
  return { saver, saved, state: () => state, finish, fail };
}

test("saves once typing pauses, and only what differs from what's stored", async () => {
  const { saver, saved, state, finish } = make();
  expect(state()).toEqual({ saving: false, untouched: true });
  saver.edit("ab", true);
  saver.edit("abc", true);
  expect(state()).toEqual({ saving: true });
  await vi.advanceTimersByTimeAsync(100);
  expect(saved).toEqual(["abc"]);
  await finish();
  expect(state()).toEqual({ saving: false });
  saver.edit("abc", true);
  await vi.advanceTimersByTimeAsync(100);
  expect(saved).toEqual(["abc"]);
});

test("one save at a time; an edit made meanwhile goes once it ends", async () => {
  const { saver, saved, finish } = make();
  saver.edit("b", true);
  await vi.advanceTimersByTimeAsync(100);
  saver.edit("c", true);
  await vi.advanceTimersByTimeAsync(100);
  expect(saved).toEqual(["b"]);
  await finish();
  expect(saved).toEqual(["b", "c"]);
});

test("flush saves a waiting edit now; a reverted or invalid edit isn't saved by it", async () => {
  const { saver, saved, state, finish } = make();
  saver.edit("b", true);
  const flushed = saver.flush();
  expect(saved).toEqual(["b"]);
  await finish();
  await flushed;

  saver.edit("c", true);
  saver.edit("b", true);
  await saver.flush();
  saver.edit("", false);
  await saver.flush();
  expect(saved).toEqual(["b"]);
  // Held back as invalid: no Saved tick.
  expect(state()).toEqual({ saving: false, held: true });
});

test("a failed save is the error until the next edit saves; reset starts over", async () => {
  const { saver, saved, state, fail } = make();
  saver.edit("b", true);
  await vi.advanceTimersByTimeAsync(100);
  fail.shift()?.(new Error("stale"));
  await vi.runAllTimersAsync();
  expect(state()).toEqual({ saving: false, error: "stale" });
  saver.reset("z");
  expect(state()).toEqual({ saving: false, untouched: true });
  saver.edit("z", true);
  await vi.advanceTimersByTimeAsync(100);
  expect(saved).toEqual(["b"]);
});

test("a save that didn't get there is tried again by itself, a refused one isn't", async () => {
  vi.useFakeTimers();
  const save = vi.fn().mockRejectedValueOnce(new TypeError("down")).mockResolvedValue(undefined);
  const saver = new Autosaver<string>(save, () => {});
  saver.reset("a");
  saver.edit("b", true);
  await vi.advanceTimersByTimeAsync(600 + RETRY_MS);
  expect(save).toHaveBeenCalledTimes(2);
  save.mockRejectedValue(new Error("changed meanwhile"));
  saver.edit("c", true);
  await vi.advanceTimersByTimeAsync(600 + 3 * RETRY_MS);
  expect(save).toHaveBeenCalledTimes(3);
  vi.useRealTimers();
});

test("flush outlasts the save that follows one under way, and says whether an edit isn't stored", async () => {
  const { saver, saved, finish } = make();
  saver.edit("b", true);
  await vi.advanceTimersByTimeAsync(100);
  saver.edit("c", true);
  let flushed = false;
  const flush = saver.flush().then(() => {
    flushed = true;
  });
  await finish();
  expect(flushed).toBe(false);
  await finish();
  await flush;
  expect(saved).toEqual(["b", "c"]);
  expect(saver.unsaved).toBe(false);
  saver.edit("d", false);
  expect(saver.unsaved).toBe(true);
});
