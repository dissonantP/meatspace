import { LINK_LIMITS, type TrackerBoard, type TrackerCard } from "@meatspace/shared";
import { expect, test } from "vitest";
import { capBoard } from "./cap-board";

const cards = (name: string, n: number, more: Partial<TrackerCard> = {}): TrackerCard[] =>
  Array.from({ length: n }, (_, i) => ({
    key: `${name}${i}`,
    space: { id: "s", name: "S" },
    status: "done" as const,
    ...more,
  }));

const board = (more: Partial<TrackerBoard>): TrackerBoard => ({
  blocked: [],
  running: [],
  queued: [],
  sleeping: [],
  done: [],
  older: false,
  ...more,
});

test("a board within what's taken from a link is left as it is", () => {
  const whole = board({ blocked: cards("b", 3), done: cards("d", 3) });
  expect(capBoard(whole)).toEqual(whole);
});

test("past it, parts counted, what needs the user stays and of the finished the latest", () => {
  const most = LINK_LIMITS.cards;
  const parent = { ...cards("p", 1)[0], subtasks: cards("part", 10) } as TrackerCard;
  const capped = capBoard(board({ blocked: [parent, ...cards("b", most - 16)], done: cards("d", 20) }));
  expect(capped.cut).toBe(true);
  expect(capped.blocked).toHaveLength(most - 15);
  expect(capped.done.map((c) => c.key)).toEqual(["d15", "d16", "d17", "d18", "d19"]);
});
