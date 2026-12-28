export type DiffLine = { mark: " " | "-" | "+"; text: string };

/** Above this many lines squared, the two texts are shown whole, one after the other. */
const COMPARED = 4_000_000;

/** The lines of `was` and `now` as one list: those kept, taken out and added. */
export function lineDiff(was: string, now: string): DiffLine[] {
  const [a, b] = [was.split("\n"), now.split("\n")];
  const line = (mark: DiffLine["mark"]) => (text: string) => ({ mark, text });
  if (a.length * b.length > COMPARED) return [...a.map(line("-")), ...b.map(line("+"))];
  // common[i][j] is how many lines a from i and b from j have in common, in order.
  const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      (common[i] as Uint16Array)[j] =
        a[i] === b[j] ? (common[i + 1]?.[j + 1] ?? 0) + 1 : Math.max(common[i + 1]?.[j] ?? 0, common[i]?.[j + 1] ?? 0);
  const out: DiffLine[] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && a[i] === b[j]) {
      out.push({ mark: " ", text: a[i] as string });
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || (common[i + 1]?.[j] ?? 0) >= (common[i]?.[j + 1] ?? 0)))
      out.push({ mark: "-", text: a[i++] as string });
    else out.push({ mark: "+", text: b[j++] as string });
  }
  return out;
}

/** Lines of the diff to show, and runs of unchanged ones far from any change to fold away. */
export type DiffRun = { folded: boolean; from: number; lines: DiffLine[] };

export function diffRuns(lines: DiffLine[], context = 3): DiffRun[] {
  const near = lines.map(() => false);
  lines.forEach((line, i) => {
    if (line.mark !== " ") near.fill(true, Math.max(i - context, 0), i + context + 1);
  });
  const runs: DiffRun[] = [];
  lines.forEach((line, i) => {
    const folded = !near[i];
    const last = runs.at(-1);
    if (last?.folded === folded) last.lines.push(line);
    else runs.push({ folded, from: i, lines: [line] });
  });
  return runs;
}
