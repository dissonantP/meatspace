/// <reference types="node" />
// navigator.css read as a file (CSS imports are empty under the tests; the import has a change to it run this): the left offsets of each part of a tree row, in
// --icon units, at depths 0-2, in the normal and the dragged-narrow navigator.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import "./navigator.css";

const css = readFileSync(new URL("./navigator.css", import.meta.url), "utf8");
const factor = (block: string) => {
  const m = block.match(/--tree-step:\s*(?:calc\(([\d.]+) \* var\(--icon\)\)|var\(--icon\))/);
  if (!m) throw new Error("no --tree-step");
  return m[1] ? Number(m[1]) : 1;
};
const normal = factor(css.match(/\.ms-nav-tree \{[^}]*\}/)?.[0] ?? "");
const narrow = factor(css.match(/@container nav \(max-width: 16rem\) \{\s*\.ms-nav-tree \{[^}]*\}/)?.[0] ?? "");
const gap = 0.5; // --tree-gap: calc(var(--icon) / 2)

describe.each([
  ["normal", normal],
  ["narrow", narrow],
])("tree row offsets (%s)", (_, step) => {
  // The row (fill, chip, needs-you box) starts at depth * step + gap; its dot sits in the slot after that, --icon wide.
  const rowStart = (d: number) => d * step + gap;
  const dotStart = rowStart; // the state slot is the row's first child
  const nameStart = (d: number) => rowStart(d) + 1;
  const lineEnd = (d: number) => (d - 1) * step + 0.5 + (step - 0.5 + gap); // last column's stub: vertical + its length
  it("starts a row right of its own tree line's end, and a child's right of its parent's name", () => {
    for (const d of [1, 2]) {
      expect(lineEnd(d)).toBeCloseTo(rowStart(d));
      expect(dotStart(d)).toBeGreaterThanOrEqual(lineEnd(d));
    }
    for (const d of [0, 1]) {
      expect(rowStart(d + 1)).toBeGreaterThan(nameStart(d));
      expect(dotStart(d + 1)).toBeGreaterThan(nameStart(d));
    }
  });
});
