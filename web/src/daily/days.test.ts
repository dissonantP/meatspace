import type { Todo } from "@meatspace/shared";
import { expect, test } from "vitest";
import { dayName, monthDays, monthName, monthStart, todosOn, waiting } from "./days";

const TODAY = "2026-12-26";
const todo = (id: string, day: string, done?: string): Todo => ({ id, text: id, day, ...(done && { done }) });

test("days and months in words", () => {
  expect(dayName(TODAY)).toBe("Saturday 26 December");
  expect(monthName(TODAY)).toBe("December 2026");
});

test("a month starts on its weekday, from Monday, and turns over the year", () => {
  const { days, before } = monthDays("2026-12-01");
  expect(before).toBe(1);
  expect([days[0], days.at(-1), days.length]).toEqual(["2026-12-01", "2026-12-31", 31]);
  expect(monthDays("2026-11-01").before).toBe(6);
  expect(monthStart(TODAY, 1)).toBe("2027-01-01");
  expect(monthStart("2027-01-31", -1)).toBe("2026-12-01");
});

test("open todos carry over to today, finished ones stay on their day, planned ones wait for theirs", () => {
  const todos = [
    todo("old", "2026-12-23"),
    todo("finished", "2026-12-23", "2026-12-24"),
    todo("finished today", "2026-12-24", TODAY),
    todo("planned", "2026-12-29"),
    todo("planned, done early", "2026-12-29", TODAY),
  ];
  const on = (day: string) => todosOn(todos, day, TODAY).map((t) => t.id);
  expect(on(TODAY)).toEqual(["old", "finished today", "planned, done early"]);
  expect(on("2026-12-24")).toEqual(["finished"]);
  expect(on("2026-12-23")).toEqual([]);
  expect(on("2026-12-29")).toEqual(["planned", "planned, done early"]);
});

test("a todo says how long it has waited", () => {
  const since = (day: string) => waiting(todo("a", day), TODAY);
  expect(since(TODAY)).toBeUndefined();
  expect(since("2026-12-25")).toBe("since yesterday");
  expect(since("2026-12-20")).toBe("since Sunday");
  expect(since("2026-12-19")).toBe("since 19 December");
});
