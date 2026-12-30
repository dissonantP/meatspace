/** One turn of a run: the turns others started since the user last wrote (task 547). */
export type RunTurn<P> = {
  /** Its prompt said its reply stands in for the earlier ones. */
  told: boolean;
  /** Its message and steps, as one row. */
  row: P;
  /** What's outside that row, in order: replies, cards waiting on you, warnings. */
  outside: P[];
};

/**
 * A run as shown: a row per message, then what's outside them, of which a whole reply that was told it replaces the
 * earlier ones leaves their texts out. It reaches back to the last turn that wasn't told, which began what it replaces.
 */
export function runParts<P>(turns: RunTurn<P>[], isReply: (part: P) => boolean, isWhole: (part: P) => boolean): P[] {
  const hidden = new Set<P>();
  let standing: P[] = [];
  for (const { told, outside } of turns) {
    if (!told) standing = [];
    const whole = told ? outside.findLast(isWhole) : undefined;
    const replies = outside.filter(isReply);
    if (!whole) {
      standing.push(...replies);
      continue;
    }
    const at = replies.indexOf(whole);
    for (const p of [...standing, ...replies.slice(0, at)]) hidden.add(p);
    standing = replies.slice(at);
  }
  return [...turns.map((t) => t.row), ...turns.flatMap((t) => t.outside.filter((p) => !hidden.has(p)))];
}
