import { useEffect, useRef } from "react";

const key = (kind: "text" | "files", spaceId: string) => `meatspace.draft.${kind}.${spaceId}`;

function read(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}

/** Keeps `value` under `k`, or forgets it when it's empty. */
function write(k: string, value: string) {
  try {
    if (value) localStorage.setItem(k, value);
    else localStorage.removeItem(k);
  } catch {
    // Storage unavailable or full: the draft just isn't kept.
  }
}

/** The unsent message text kept for a space. */
export const loadDraftText = (spaceId: string) => read(key("text", spaceId)) ?? "";
export const saveDraftText = (spaceId: string, text: string) => write(key("text", spaceId), text.trim() ? text : "");

/** The files attached to a space's unsent message (only those already saved in the space have a path). */
export function loadDraftFiles<T extends { path?: string }>(spaceId: string): T[] {
  try {
    const files: unknown = JSON.parse(read(key("files", spaceId)) ?? "[]");
    return Array.isArray(files) ? files.filter((f) => typeof f?.path === "string") : [];
  } catch {
    return [];
  }
}
export function saveDraftFiles<T extends { path?: string }>(spaceId: string, files: T[]) {
  const saved = files.filter((f) => f.path);
  write(key("files", spaceId), saved.length ? JSON.stringify(saved) : "");
}

const DELAY = 400;

/**
 * Writes `value` (debounced) with `save` as it changes, and at once when the component goes away or
 * the page is hidden, closed or reloaded, so the last keystrokes survive. `save` gets the latest value, never a stale one.
 */
export function useKeptDraft<T>(value: T, save: (value: T) => void) {
  const latest = useRef({ value, save, dirty: false });
  const first = useRef(true);
  latest.current.save = save;
  latest.current.value = value;
  const flush = useRef(() => {
    const l = latest.current;
    if (!l.dirty) return;
    l.dirty = false;
    l.save(l.value);
  }).current;

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the value changes
  useEffect(() => {
    // What was just loaded needs no writing back.
    if (first.current) {
      first.current = false;
      return;
    }
    latest.current.dirty = true;
    const timer = setTimeout(flush, DELAY);
    return () => clearTimeout(timer);
  }, [value, flush]);

  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);
}
