import { describe, expect, it } from "vitest";
import { nearestTextSize, stepTextSize } from "./textSize";
import { wheelPx, zoomKey } from "./textZoom";

describe("text zoom", () => {
  it("steps through the sizes with + and −, stopping at the ends, and 0 resets", () => {
    expect(zoomKey("medium", "=")).toBe("large");
    expect(zoomKey("medium", "+")).toBe("large");
    expect(zoomKey("medium", "-")).toBe("small");
    expect(zoomKey("small", "-")).toBe("small");
    expect(zoomKey("larger", "+")).toBe("larger");
    expect(zoomKey("larger", "0")).toBe("medium");
    expect(zoomKey("medium", "k")).toBeUndefined();
  });

  it("snaps a running size to the nearest one", () => {
    expect(nearestTextSize(10)).toBe("small");
    expect(nearestTextSize(18.9)).toBe("medium");
    expect(nearestTextSize(19.1)).toBe("large");
    expect(nearestTextSize(40)).toBe("larger");
    expect(stepTextSize("large", 2)).toBe("larger");
  });

  it("moves one size per mouse-wheel notch", () => {
    expect(nearestTextSize(wheelPx(18, -100))).toBe("large");
    expect(nearestTextSize(wheelPx(18, 100))).toBe("small");
    expect(nearestTextSize(wheelPx(18, -10))).toBe("medium");
  });
});
