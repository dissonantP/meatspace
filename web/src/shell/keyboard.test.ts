import { describe, expect, it } from "vitest";
import { type KeyboardState, nextKeyboard } from "./keyboard";

const start: KeyboardState = { width: 0, tallest: 0, up: false };

describe("nextKeyboard", () => {
  it("is down when the window is short but nothing is being typed in", () => {
    // Tallest recorded with the browser chrome hidden, then the chrome came back: shorter, no keyboard.
    let s = nextKeyboard(start, 2076, 2000, false, true);
    s = nextKeyboard(s, 2076, 1850, false, true);
    expect(s.up).toBe(false);
    expect(s.tallest).toBe(1850);
  });
  it("is up when a field has focus and the window shrinks", () => {
    let s = nextKeyboard(start, 390, 844, false, true);
    s = nextKeyboard(s, 390, 844, true, true);
    s = nextKeyboard(s, 390, 430, true, true);
    expect(s.up).toBe(true);
  });
  it("comes back down when the field loses focus or the window grows again", () => {
    let s = nextKeyboard(start, 390, 844, false, true);
    s = nextKeyboard(s, 390, 430, true, true);
    expect(nextKeyboard(s, 390, 430, false, true).up).toBe(false);
    expect(nextKeyboard(s, 390, 844, true, true).up).toBe(false);
  });
  it("never counts on a pointer that isn't touch, and re-measures at a new width", () => {
    let s = nextKeyboard(start, 1440, 900, true, false);
    expect(nextKeyboard(s, 1440, 500, true, false).up).toBe(false);
    s = nextKeyboard(start, 390, 844, true, true);
    expect(nextKeyboard(s, 800, 500, true, true).up).toBe(false);
  });
});
