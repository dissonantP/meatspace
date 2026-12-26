import type { TaskEntry, TaskStatus } from "@meatspace/shared";
import { expect, test } from "vitest";
import { summaryOf } from "./TaskList";

const list = (...statuses: TaskStatus[]) =>
  statuses.map((status, i): TaskEntry => ({ id: `${i}`, text: `task ${i}`, status }));

test("the line leads with what's being done now, then counts the rest", () => {
  expect(summaryOf([], true)).toBeUndefined();
  expect(summaryOf(list("now"), true)).toEqual({ text: "task 0", label: "Now:" });
  expect(summaryOf(list("next", "now", "next"), true)).toEqual({ text: "task 1", label: "Now:", rest: "2 more next" });
  expect(summaryOf(list("now", "now", "next"), true)?.rest).toBe("2 more");
  expect(summaryOf(list("next", "next"), true)).toEqual({ text: "task 0", label: "Next:", rest: "1 more" });
});

test("while the agent isn't working, nothing says it's being done now", () => {
  expect(summaryOf(list("now", "next"), false)).toEqual({ text: "task 0", rest: "1 more" });
  expect(summaryOf(list("next"), false)).toEqual({ text: "task 0", label: "Next:" });
});
