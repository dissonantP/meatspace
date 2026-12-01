import { expect, test } from "vitest";
import { noticeOf } from "./serverNotice";

test("the notice says what's most pressing", () => {
  const none = { restarting: false, restarted: false, lost: false };
  expect(noticeOf(none)).toBeUndefined();
  expect(noticeOf({ ...none, lost: true })).toMatch(/lost/);
  expect(noticeOf({ ...none, restarted: true, lost: true })).toBe("Meatspace restarted");
  expect(noticeOf({ restarting: true, restarted: false, lost: true })).toMatch(/restarting for a deploy/);
});
