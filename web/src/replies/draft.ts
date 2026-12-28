import { createContext, useContext, useSyncExternalStore } from "react";

/** The unsent message's text, held where both the message box and a reply's options can reach it. */
export type DraftStore = {
  get: () => string;
  set: (text: string | ((now: string) => string)) => void;
  subscribe: (changed: () => void) => () => void;
};

export function draftStore(initial: string): DraftStore {
  let text = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => text,
    set: (next) => {
      text = typeof next === "function" ? next(text) : next;
      for (const changed of listeners) changed();
    },
    subscribe: (changed) => {
      listeners.add(changed);
      return () => listeners.delete(changed);
    },
  };
}

export const useDraftText = (store: DraftStore) => useSyncExternalStore(store.subscribe, store.get);

/** The message box of the chat a reply is in, if it's in one. */
export const DraftContext = createContext<DraftStore | undefined>(undefined);

/**
 * `draft` once `name` is clicked among `options`: its line is taken out if it's there, else it takes the place of
 * another of these options, or goes on a line after what's written.
 */
export function picked(draft: string, name: string, options: string[]): string {
  const lines = draft.split("\n");
  if (lines.includes(name)) return lines.filter((l) => l !== name).join("\n");
  const kept = lines.filter((l) => !options.includes(l));
  return [kept.join("\n").trimEnd(), name].filter(Boolean).join("\n");
}

export function useChoice(options: string[]) {
  const store = useContext(DraftContext);
  const text = useSyncExternalStore(store?.subscribe ?? never, store?.get ?? empty, store?.get ?? empty);
  const lines = text.split("\n");
  return {
    chosen: (name: string) => lines.includes(name),
    pick: store && ((name: string) => store.set((now) => picked(now, name, options))),
  };
}
const never = () => () => {};
const empty = () => "";
