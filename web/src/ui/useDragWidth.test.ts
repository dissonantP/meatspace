import { expect, test } from "vitest";
import { edgeWidth, grabOffset } from "./useDragWidth";

const box = { left: 100, right: 500 };

test("a right-edge grab keeps its offset from the edge", () => {
  const grabbed = grabOffset("right", box, 503);
  expect(grabbed).toBe(3);
  expect(edgeWidth("right", box, 503, grabbed)).toBe(400);
  expect(edgeWidth("right", box, 603, grabbed)).toBe(500);
});

test("a left-edge grab widens as the pointer moves left", () => {
  const grabbed = grabOffset("left", box, 98);
  expect(edgeWidth("left", box, 98, grabbed)).toBe(400);
  expect(edgeWidth("left", box, 48, grabbed)).toBe(450);
});
