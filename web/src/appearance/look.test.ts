/// <reference types="node" />
// tokens.css read as a file: CSS imports are empty under the tests. The import has a change to it run this.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import "../ui/tokens.css";
import { DEFAULT_LOOK, lookCss, readLook } from "./look";
import { COLOR_TOKENS, isLight, PRESETS } from "./schemes";

/** The color tokens tokens.css sets, with their values: every #hex custom property. */
const tokensCss = readFileSync(new URL("../ui/tokens.css", import.meta.url), "utf8");
const cssColors = Object.fromEntries(
  [...tokensCss.matchAll(/--([\w-]+):\s*(#[0-9a-f]+);/gi)].map(([, name, value]) => [name, value]),
);

describe("color schemes", () => {
  it("cover every color token the App uses, and Swiss is the tokens' own values", () => {
    expect(COLOR_TOKENS.toSorted()).toEqual(Object.keys(cssColors).toSorted());
    expect(PRESETS.swiss.colors).toEqual(cssColors);
    for (const { colors } of Object.values(PRESETS))
      expect(Object.keys(colors).toSorted()).toEqual(COLOR_TOKENS.toSorted());
  });

  it("tells a light scheme by its background", () => {
    expect(isLight(PRESETS.paper.colors)).toBe(true);
    expect(isLight(PRESETS.ember.colors)).toBe(false);
  });
});

describe("the look", () => {
  it("falls back to the default for anything it doesn't know", () => {
    expect(readLook(null)).toEqual(DEFAULT_LOOK);
    expect(readLook("not json")).toEqual(DEFAULT_LOOK);
    expect(readLook(JSON.stringify({ font: "comic", scheme: "gone" }))).toEqual(DEFAULT_LOOK);
  });

  it("gives an older custom scheme the default's color for a token added since", () => {
    const { ok: _, ...colors } = PRESETS.paper.colors;
    const look = readLook(JSON.stringify({ scheme: "c1", custom: { c1: { name: "Mine", colors } } }));
    expect(look.scheme).toBe("c1");
    expect(look.custom.c1?.colors).toEqual({ ...PRESETS.paper.colors, ok: PRESETS.swiss.colors.ok });
  });

  it("gives a light scheme saved before there was a sheet Paper's", () => {
    const { sheet: _, "sheet-line": __, ...colors } = PRESETS.paper.colors;
    const look = readLook(JSON.stringify({ scheme: "c1", custom: { c1: { name: "Mine", colors } } }));
    expect(look.custom.c1?.colors).toEqual(PRESETS.paper.colors);
  });

  it("keeps only hex colors from a saved scheme, so nothing else reaches the stylesheet", () => {
    const colors = { ...PRESETS.paper.colors, bg: "#000; } body { color: red", fg: 5 };
    const look = readLook(JSON.stringify({ scheme: "c1", custom: { c1: { name: "Mine", colors } } }));
    expect(look.custom.c1?.colors).toEqual({
      ...PRESETS.paper.colors,
      bg: PRESETS.swiss.colors.bg,
      fg: PRESETS.swiss.colors.fg,
    });
  });

  it("sets every token, the fonts and the color scheme", () => {
    const css = lookCss({ ...DEFAULT_LOOK, scheme: "paper", style: "light" });
    expect(css).toContain("--bg: #f7f6f3;");
    expect(css).toContain("--fw: 300;");
    expect(css).toContain("color-scheme: light;");
  });
});
