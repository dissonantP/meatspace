import { expect, test } from "vitest";
import { edgeSize, grabOffset, mostSize } from "./useDragSize";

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

test("a size that's only the most keeps what was asked for, and nothing where the panel couldn't move", () => {
  expect(mostSize(100, 100, 300)).toBeUndefined();
  expect(mostSize(200, 260, 400)).toBe(400);
  expect(mostSize(300, 180, 180)).toBe(180);
  expect(mostSize(300, 90, 40)).toBe(90);
});
