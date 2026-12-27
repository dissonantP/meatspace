import { ACTIVITY_VERSION, type ActivityEvent, type ActivityPayload } from "@meatspace/shared";
import { expect, test } from "vitest";
import { pendingWakeup } from "./wakeups";

/** A log with a line at each of these minutes past noon. */
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 12, minute)).toISOString();
const log = (...lines: [minute: number, payload: ActivityPayload][]): ActivityEvent[] =>
  lines.map(([minute, p], i) => ({
    v: ACTIVITY_VERSION,
    sessionId: "s",
    seq: i + 1,
    pos: i + 1,
    ts: at(minute),
    ...p,
  }));
const set: [number, ActivityPayload] = [1, { type: "wakeup_set", at: at(10) }];
const ended: ActivityPayload = { type: "turn_end", stopReason: "end_turn" };

test("a wakeup is pending until the agent was awake at its time, and one that was lost still is", () => {
  expect(pendingWakeup(log(set))).toBe(at(10));
  expect(pendingWakeup(log(set, [2, ended], [5, { type: "prompt", text: "x" }], [6, ended]))).toBe(at(10));
  expect(pendingWakeup(log(set, [20, { type: "server_stopping" }]))).toBe(at(10));
  expect(pendingWakeup(log(set, [3, { type: "session_crashed", reason: "r" }]))).toBe(at(10));
  expect(pendingWakeup(log(set, [3, { type: "session_slept", update: true }]))).toBe(at(10));
  expect(pendingWakeup(log(set, [10, { type: "own_turn" }]))).toBeUndefined();
  expect(pendingWakeup(log(set, [9, { type: "prompt", text: "x" }], [11, ended]))).toBeUndefined();
});

test("it's no longer once it was taken back, told as lost, or its session is another process's", () => {
  expect(pendingWakeup(log(set, [2, { type: "wakeup_set", at: at(2) }]))).toBeUndefined();
  expect(pendingWakeup(log(set, [2, { type: "wakeup_set", at: at(10), lost: true }]))).toBeUndefined();
  expect(pendingWakeup(log(set, [2, { type: "session_slept" }]))).toBeUndefined();
  expect(pendingWakeup(log(set, [2, { type: "wakeup_set", at: at(30) }]))).toBe(at(30));
});
