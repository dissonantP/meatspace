import { useState } from "react";
import type { Spaces } from "../spaces/spaces";

/** What the Folders list is narrowed to: spaces with activity, and/or with any of the tags. */
export type NavFilter = { activity: boolean; tags: string[] };

const FILTER_KEY = "meatspace.navigatorFilter";

function saved(): NavFilter {
  try {
    const f = JSON.parse(localStorage.getItem(FILTER_KEY) ?? "null");
    if (f && typeof f.activity === "boolean" && Array.isArray(f.tags)) return f;
  } catch {}
  return { activity: false, tags: [] };
}

/** The filter, remembered. */
export function useNavFilter() {
  const [filter, setState] = useState(saved);
  const setFilter = (f: NavFilter) => {
    setState(f);
    try {
      localStorage.setItem(FILTER_KEY, JSON.stringify(f));
    } catch {}
  };
  return { filter, setFilter };
}

export const isFiltering = (f: NavFilter) => f.activity || f.tags.length > 0;

/**
 * The spaces the filter keeps: those that match every part of it (activity: blocked, crashed, new updates or needs-you;
 * tags: any of the picked ones), and their ancestors so the hierarchy stays. Siblings that don't match are out.
 */
export function shownBy(data: Spaces, f: NavFilter): Set<string> {
  const shown = new Set<string>();
  for (const s of data.spaces ?? []) {
    if (f.activity && !s.reason && !s.needsYou) continue;
    if (f.tags.length && !s.tags?.some((t) => f.tags.includes(t))) continue;
    shown.add(s.id);
    for (const a of data.ancestorsOf(s)) shown.add(a.id);
  }
  return shown;
}
