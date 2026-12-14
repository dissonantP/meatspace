import { expect, test } from "vitest";
import { DOCK_DRAG, isDockDrag } from "./dockDrag";

test("finds the dock type in an array or a DOMStringList-like", () => {
  expect(isDockDrag([DOCK_DRAG])).toBe(true);
  expect(isDockDrag({ length: 1, 0: DOCK_DRAG })).toBe(true);
  expect(isDockDrag(["Files"])).toBe(false);
  expect(isDockDrag(undefined)).toBe(false);
});
