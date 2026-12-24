import { expect, test } from "vitest";
import { isPinDrag, PIN_DRAG } from "./pinDrag";

test("finds the pin type in an array or a DOMStringList-like", () => {
  expect(isPinDrag([PIN_DRAG])).toBe(true);
  expect(isPinDrag({ length: 1, 0: PIN_DRAG })).toBe(true);
  expect(isPinDrag(["Files"])).toBe(false);
  expect(isPinDrag(undefined)).toBe(false);
});
