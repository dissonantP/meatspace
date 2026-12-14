import { describe, expect, it } from "vitest";
import { paneZoomKey } from "./paneZoom";

describe("pane zoom", () => {
  it("steps through the levels, stops at the ends, and 0 resets", () => {
    expect(paneZoomKey(1, "+")).toBe(1.125);
    expect(paneZoomKey(1, "-")).toBe(0.875);
    expect(paneZoomKey(0.75, "-")).toBe(0.75);
    expect(paneZoomKey(2, "=")).toBe(2);
    expect(paneZoomKey(1.5, "0")).toBe(1);
    expect(paneZoomKey(1, "k")).toBeUndefined();
  });
});
