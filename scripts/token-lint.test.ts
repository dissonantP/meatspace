import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lintCss, lintDir, lintInlineStyles } from "./token-lint.ts";

describe("lintCss", () => {
  it("catches raw colors and sizes, with their lines", () => {
    const css = `.a {\n  color: #fff;\n  padding: 13px var(--sp-2);\n  background: rgb(0 0 0);\n  border-color: red;\n}`;
    expect(lintCss(css)).toEqual([
      { line: 2, problem: "raw color #fff" },
      { line: 3, problem: "raw size 13px" },
      { line: 4, problem: "raw color rgb(" },
      { line: 5, problem: "raw color red" },
    ]);
  });

  it("passes tokens, unitless numbers, percentages, keywords, selectors and query conditions", () => {
    const css = `/* #fff 13px */
@media (max-width: 700px) {
  #main.red:hover:not(.b) > a { color: var(--fg); width: 100%; flex: 1; box-shadow: 0 0 0 var(--bw) var(--accent-line); }
  .b { background: transparent; color: currentColor; font-family: "Red Hat"; padding: calc(2 * var(--sp-4)); }
}`;
    expect(lintCss(css)).toEqual([]);
  });

  it("catches negative lengths but not digits in names", () => {
    expect(lintCss(".a { margin: 0 -13px; top: -1rem; gap: var(--gap-2px) }")).toEqual([
      { line: 1, problem: "raw size -13px" },
      { line: 1, problem: "raw size -1rem" },
    ]);
  });

  it("catches raw values in custom properties too", () => {
    expect(lintCss(".a { --gap: 1.5rem }")).toEqual([{ line: 1, problem: "raw size 1.5rem" }]);
  });
});

describe("lintInlineStyles", () => {
  it("catches raw colors, sizes and bare numbers in style objects", () => {
    const tsx = `<div\n  style={{ color: "#fff", width: 13,\n    margin: "4px", opacity: 0 }}\n  title="#fff 13px"\n/>`;
    expect(lintInlineStyles(tsx)).toEqual([
      { line: 2, problem: "raw color #fff" },
      { line: 3, problem: "raw size 4px" },
      { line: 2, problem: "raw size 13 (React adds px)" },
    ]);
  });

  it("treats // in a string as part of the string", () => {
    expect(lintInlineStyles(`<div style={{ background: "url(https://x/a.png)", width: "4px" }} />`)).toEqual([
      { line: 1, problem: "raw size 4px" },
    ]);
  });

  it("passes tokens and dynamic values", () => {
    expect(
      lintInlineStyles(
        `<div style={{ width: "var(--row-h)", left: \`\${x}px\`, ["--depth" as string]: depth, flex: n, zIndex: 2, flexGrow: 1, lineHeight: 1.4, background: "url(https://x/a.png)" }} />`,
      ),
    ).toEqual([]);
  });
});

describe("lintDir", () => {
  it("names the file and line, and skips the tokens stylesheet", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-lint-"));
    mkdirSync(join(dir, "row"));
    writeFileSync(join(dir, "tokens.css"), ".ms { --fg: #e8e8e8; --sp-1: 2px; }");
    writeFileSync(join(dir, "row/row.css"), ".row {\n  color: #fff;\n  height: 13px;\n}");
    expect(lintDir(dir)).toEqual([
      `${join(dir, "row/row.css")}:2: raw color #fff; use a token from ${join(dir, "tokens.css")}`,
      `${join(dir, "row/row.css")}:3: raw size 13px; use a token from ${join(dir, "tokens.css")}`,
    ]);
  });
});
