import { expect, test } from "vitest";
import { edgeSize, grabOffset } from "./useDragSize";

const box = { left: 100, right: 500, top: 50, bottom: 250 };
const at = (clientX: number, clientY = 0) => ({ clientX, clientY });

test("a right-edge grab keeps its offset from the edge", () => {
  const grabbed = grabOffset("right", box, at(503));
  expect(grabbed).toBe(3);
  expect(edgeSize("right", box, at(503), grabbed)).toBe(400);
  expect(edgeSize("right", box, at(603), grabbed)).toBe(500);
});

test("a left-edge grab widens as the pointer moves left", () => {
  const grabbed = grabOffset("left", box, at(98));
  expect(edgeSize("left", box, at(98), grabbed)).toBe(400);
  expect(edgeSize("left", box, at(48), grabbed)).toBe(450);
});

test("a bottom-edge grab sets the height", () => {
  const grabbed = grabOffset("bottom", box, at(0, 246));
  expect(edgeSize("bottom", box, at(0, 246), grabbed)).toBe(200);
  expect(edgeSize("bottom", box, at(0, 346), grabbed)).toBe(300);
});
