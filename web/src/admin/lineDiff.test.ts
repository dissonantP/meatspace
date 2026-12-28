import { expect, test } from "vitest";
import { diffRuns, lineDiff } from "./lineDiff";

test("says which lines went and came", () => {
  expect(lineDiff("a\nb\nc", "a\nx\nc").map((l) => l.mark + l.text)).toEqual([" a", "-b", "+x", " c"]);
});

test("folds what's unchanged away from a change", () => {
  const was = Array.from({ length: 20 }, (_, i) => `${i}`);
  const runs = diffRuns(lineDiff(was.join("\n"), was.with(10, "x").join("\n")));
  expect(runs.map((r) => [r.folded, r.lines.length])).toEqual([
    [true, 7],
    [false, 8],
    [true, 6],
  ]);
});
