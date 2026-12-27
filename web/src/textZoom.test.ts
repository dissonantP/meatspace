import { describe, expect, it } from "vitest";
import { stepTextSize } from "./textSize";
import { wheelPx, zoomKey } from "./textZoom";

describe("text zoom", () => {
  it("steps from any size with + and −, stopping at the ends, and 0 resets", () => {
    expect(zoomKey(18, "=")).toBe(20);
    expect(zoomKey(18, "+")).toBe(20);
    expect(zoomKey(17.3, "-")).toBe(15.3);
    expect(zoomKey(13, "-")).toBe(12);
    expect(zoomKey(21, "+")).toBe(22);
    expect(zoomKey(22, "0")).toBe(18);
    expect(zoomKey(18, "k")).toBeUndefined();
    expect(stepTextSize(12, 2)).toBe(16);
  });

  it("moves one step per mouse-wheel notch, and part of one for less", () => {
    expect(wheelPx(18, -100)).toBe(20);
    expect(wheelPx(18, 100)).toBe(16);
    expect(wheelPx(18, -10)).toBeCloseTo(18.2);
    // A trackpad's pinch comes as many tiny deltas, each from the size last kept.
    expect(stepTextSize(wheelPx(18, -1), 0)).toBeCloseTo(18.02);
  });
});
