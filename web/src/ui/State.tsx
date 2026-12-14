import "./state.css";

export type SpaceState = "working" | "idle" | "blocked" | "crashed" | "restarting" | "new" | "waiting";

export const STATE_WORDS: Record<SpaceState, string> = {
  working: "working",
  idle: "idle",
  blocked: "blocked",
  crashed: "crashed",
  restarting: "restarting",
  new: "new updates",
  waiting: "waiting on background work",
};

/**
 * A space's state: a mark (a dot, or a square for blocked and crashed) and, unless `dot`, its word
 * (or `label`, e.g. what's working). A dot alone carries the word as its tooltip and accessible name.
 */
export function StateIndicator({ state, dot = false, label }: { state: SpaceState; dot?: boolean; label?: string }) {
  const word = label ?? STATE_WORDS[state];
  if (dot) return <span className="ms-st" data-state={state} role="img" title={word} aria-label={word} />;
  return (
    <span className="ms-st" data-state={state}>
      {word}
    </span>
  );
}
