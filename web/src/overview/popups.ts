import type { Need } from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { active } from "./overview";

/** What has popped up, by need: its version, and when it was last on the list. Kept per browser. */
const KEY = "meatspace.popped";
/** How long one that left the list is remembered: a machine that drops and comes back brings it back. */
const REMEMBERED_MS = 24 * 3600_000;

type Popped = Record<string, [version: string, at: number]>;

const load = (): Popped => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Popped;
  } catch {
    return {};
  }
};

/**
 * The needs that haven't popped up yet, and what to remember once they have. One with nothing to do about it, as an
 * update that's running, is no news.
 */
export function newNeeds(popped: Popped, needs: readonly Need[], now: number): { fresh: Need[]; popped: Popped } {
  const next: Popped = Object.fromEntries(Object.entries(popped).filter(([, [, at]]) => now - at < REMEMBERED_MS));
  const asking = needs.filter((n) => n.actions.length);
  const fresh = asking.filter((n) => next[n.id]?.[0] !== n.version);
  for (const n of asking) next[n.id] = [n.version, now];
  return { fresh, popped: next };
}

/**
 * A pop-up for each thing new on the list, staying until it's closed or opened, or dealt with. `reading` is whether the
 * list itself is showing, where nothing needs to pop up.
 */
export function useNeedPopups(needs: readonly Need[] | undefined, reading: boolean) {
  const [shown, setShown] = useState<string[]>([]);
  useEffect(() => {
    if (!needs) return;
    const next = newNeeds(load(), active(needs), Date.now());
    localStorage.setItem(KEY, JSON.stringify(next.popped));
    if (!reading && next.fresh.length) setShown((old) => [...new Set([...old, ...next.fresh.map((n) => n.id)])]);
    if (reading) setShown([]);
  }, [needs, reading]);
  const dismiss = useCallback((id: string) => setShown((old) => old.filter((i) => i !== id)), []);
  return { shown: active(needs).filter((n) => shown.includes(n.id)), dismiss };
}
