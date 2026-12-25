import { afterEach, expect, test, vi } from "vitest";
import { place, pointBox } from "./anchor";

afterEach(() => vi.unstubAllGlobals());

/** Where a 200×150 menu goes on a 400×800 screen. */
function placed(at: DOMRect, tall = 150) {
  vi.stubGlobal("innerWidth", 400);
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "10px" }));
  const card = { offsetWidth: 200, offsetHeight: tall, style: { left: "", top: "", maxHeight: "" } };
  place(card as unknown as HTMLElement, at);
  return { left: Number.parseFloat(card.style.left), top: Number.parseFloat(card.style.top) };
}

test("a menu opened by a finger stays clear of it and on the screen", () => {
  vi.stubGlobal(
    "DOMRect",
    class {
      constructor(
        public left: number,
        public top: number,
        public width: number,
        public height: number,
      ) {}
      get right() {
        return this.left + this.width;
      }
      get bottom() {
        return this.top + this.height;
      }
    },
  );
  // Below the finger and to its right; near the bottom right corner, above it and to its left.
  expect(placed(pointBox(50, 40, true))).toEqual({ left: 50, top: 69 });
  expect(placed(pointBox(390, 780, true))).toEqual({ left: 190, top: 601 });
  // Too tall for either side of the finger: beside it, whole.
  expect(placed(pointBox(50, 400, true), 500)).toEqual({ left: 74, top: 150 });
  expect(placed(pointBox(390, 400, true), 500)).toEqual({ left: 166, top: 150 });
  // A mouse has nothing to stay clear of.
  expect(placed(pointBox(50, 40, false))).toEqual({ left: 50, top: 45 });
});
