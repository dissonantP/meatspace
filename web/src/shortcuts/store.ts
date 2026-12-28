import { type ShortcutId, Shortcuts } from "@meatspace/shared";
import { useEffect, useState, useSyncExternalStore } from "react";
import { errorText, putJson } from "../api";
import { POLL_MS } from "../spaces/spaces";
import { usePolled } from "../usePolled";
import { setChangedShortcuts } from "./shortcuts";

const URL = "/api/settings/shortcuts";
const parse = (body: unknown) => Shortcuts.parse(body);

/** The changed shortcuts, the same wherever they're read. */
let current: Shortcuts = {};
const listeners = new Set<() => void>();

function show(next: Shortcuts) {
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  setChangedShortcuts(next);
  for (const changed of listeners) changed();
}

const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => listeners.delete(changed);
};

export const useChangedShortcuts = () =>
  useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  );

/** Keeps the changed shortcuts read from the server, and changes one. */
export function useShortcutSettings() {
  const { value, refresh } = usePolled(URL, parse, POLL_MS);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (value) show(value);
  }, [value]);
  /** Gives a shortcut new keys, or with none given, its default back. */
  const save = (id: ShortcutId, keys?: string[]) => {
    setError(undefined);
    const next = { ...current };
    if (keys) next[id] = keys;
    else delete next[id];
    show(next);
    void putJson(`${URL}/${id}`, { keys: keys ?? null })
      .catch((e) => setError(errorText(e)))
      .finally(refresh);
  };
  return { save, error };
}
