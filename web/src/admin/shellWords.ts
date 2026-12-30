/**
 * A command line as its words, the way a shell splits it (no expansion): words are split on
 * whitespace; '…' keeps everything in it, "…" too apart from \" and \\, and \ outside quotes
 * keeps the next character. Undefined if a quote isn't closed.
 */
export function splitWords(line: string): string[] | undefined {
  const words: string[] = [];
  /** The word so far, and whether one has started (an empty '' is a word). */
  let word = "";
  let started = false;
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quote === "'") {
      if (c === "'") quote = undefined;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = undefined;
      else if (c === "\\" && (line[i + 1] === '"' || line[i + 1] === "\\")) word += line[++i] as string;
      else word += c;
    } else if (/\s/.test(c)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      started = true;
      if (c === "'" || c === '"') quote = c;
      else if (c === "\\" && i + 1 < line.length) word += line[++i] as string;
      else word += c;
    }
  }
  if (quote) return undefined;
  if (started) words.push(word);
  return words;
}

/** What's wrong with a command line as typed, if anything. */
export const quoteProblem = (line: string) => (splitWords(line) ? undefined : "A quote isn't closed.");

/** Words as one command line that splitWords reads back the same: a word with anything special in it is single-quoted. */
export const joinWords = (words: readonly string[]) =>
  words.map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`)).join(" ");
