import { expect, test } from "vitest";
import { dropIndex, edgeScroll, follow, shifts } from "./pinReorder";

// Three pins of different widths, side by side.
const boxes = [
  { left: 0, width: 100 },
  { left: 100, width: 60 },
  { left: 160, width: 80 },
];

test("a pin lands past each neighbour whose middle the pointer has passed", () => {
  expect([10, 129, 131, 201, 999].map((x) => dropIndex(x, boxes, 0))).toEqual([0, 0, 1, 2, 2]);
  expect([201, 199, 129, 49].map((x) => dropIndex(x, boxes, 2))).toEqual([2, 2, 1, 0]);
});

test("the others make room and the dragged pin takes the gap", () => {
  expect(shifts(boxes, 0, 2)).toEqual([140, -100, -100]);
  expect(shifts(boxes, 2, 0)).toEqual([80, 80, -160]);
  expect(shifts(boxes, 1, 1)).toEqual([0, 0, 0]);
});

test("a finger's pin follows it without leaving the pins", () => {
  expect([-500, 30, 500].map((dx) => follow(boxes, 1, dx))).toEqual([-100, 30, 80]);
});

test("the strip scrolls only near its ends, faster nearer them", () => {
  expect([0, 20, 100, 200, 300, 380, 400, 900].map((x) => edgeScroll(x, 0, 400))).toEqual([
    -10, -5, 0, 0, 0, 5, 10, 10,
  ]);
});
