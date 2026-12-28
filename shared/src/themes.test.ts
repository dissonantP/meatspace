import { describe, expect, it } from "vitest";
import { ThemeName, ThemeSpec } from "./themes";

const colors = {
  ground: ["#ffffff", "#101010"],
  ink: ["#111111", "#eeeeee"],
  dim: ["#555555", "#aaaaaa"],
  line: ["#cccccc", "#444444"],
  main: ["#0044aa", "#88bbff"],
  ok: ["#106030", "#80d0a0"],
  now: ["#805000", "#e0b060"],
  bad: ["#a01020", "#ff9090"],
  tile: ["#f4f4f4", "#1c1c1c"],
};

describe("themes", () => {
  it("takes colors that can be read in both schemes", () => {
    expect(ThemeSpec.safeParse({ colors, font: "serif" }).success).toBe(true);
  });

  it("refuses ink that's too faint in either scheme", () => {
    const faint = { ...colors, ink: ["#111111", "#222222"] };
    expect(ThemeSpec.safeParse({ colors: faint }).success).toBe(false);
  });

  it("refuses anything but its own choices", () => {
    for (const spec of [
      { css: "body{display:none}" },
      { font: "url(https://example.com/a.woff)" },
      { colors: { ...colors, ink: ["var(--x)", "#eeeeee"] } },
    ])
      expect(ThemeSpec.safeParse(spec).success).toBe(false);
  });

  it("keeps a built-in's name for the built-in", () => {
    expect(ThemeName.safeParse("Zine").success).toBe(false);
    expect(ThemeName.safeParse("No theme").success).toBe(false);
    expect(ThemeName.safeParse("Gazette").success).toBe(true);
  });
});
