import { describe, expect, it } from "vitest";
import { stepped } from "../navigator/useNavShortcuts";
import { assignable, comboOf, keyLabel, type Press } from "./keys";
import { clashes, keysFor, SHORTCUTS } from "./shortcuts";

const press = (key: string, code: string, mods: Partial<Press> = {}): Press => ({
  key,
  code,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("comboOf", () => {
  it("names Ctrl and Cmd alike", () => {
    expect(comboOf(press("k", "KeyK", { ctrlKey: true }))).toBe("Mod+K");
    expect(comboOf(press("k", "KeyK", { metaKey: true }))).toBe("Mod+K");
    expect(comboOf(press("K", "KeyK", { ctrlKey: true, shiftKey: true }))).toBe("Mod+Shift+K");
  });
  it("names a symbol by its character, wherever the layout has it", () => {
    expect(comboOf(press("?", "Slash", { shiftKey: true }))).toBe("?");
    expect(comboOf(press("?", "Minus", { ctrlKey: true, shiftKey: true }))).toBe("Mod+?");
  });
  it("names the physical key when Option or a non-Latin layout changes the character", () => {
    expect(comboOf(press("«", "Backslash", { altKey: true }))).toBe("Alt+\\");
    expect(comboOf(press("л", "KeyK", { ctrlKey: true }))).toBe("Mod+K");
  });
  it("keeps the layout's own letter with Alt", () => {
    expect(comboOf(press("a", "KeyQ", { altKey: true }))).toBe("Alt+A");
  });
  it("ignores a modifier on its own", () => {
    expect(comboOf(press("Alt", "AltLeft", { altKey: true }))).toBeUndefined();
  });
});

describe("the shortcut list", () => {
  it("has no two on the same keys by default", () => {
    for (const s of SHORTCUTS) for (const k of s.keys) expect(clashes(s, k, {})).toEqual([]);
  });
  it("uses the user's keys, and finds a clash with them", () => {
    const changed = { nextSpace: ["Mod+K"] };
    expect(keysFor("nextSpace", changed)).toEqual(["Mod+K"]);
    const next = SHORTCUTS.find((s) => s.id === "nextSpace");
    expect(next && clashes(next, "Mod+K", changed).map((s) => s.id)).toEqual(["jumpToSearch"]);
  });
  it("won't take a key that isn't typed text without Ctrl, Cmd or Alt", () => {
    expect(assignable("ArrowUp")).toBe(false);
    expect(assignable("Enter")).toBe(false);
    expect(assignable("F6")).toBe(true);
    expect(assignable("Alt+ArrowUp")).toBe(true);
  });
  it("shows a combination", () => {
    expect(keyLabel("Mod+?")).toBe("Ctrl Shift ?");
    expect(keyLabel("Mod++")).toBe("Ctrl +");
    expect(keyLabel("Alt+ArrowDown")).toBe("Alt ↓");
  });
});

describe("stepped", () => {
  it("stops at the ends, and starts from an end with nothing open", () => {
    expect([stepped(0, -1, 3), stepped(2, 1, 3), stepped(1, 1, 3)]).toEqual([0, 2, 2]);
    expect([stepped(-1, 1, 3), stepped(-1, -1, 3)]).toEqual([0, 2]);
  });
});
