import { type CustomTheme, Replies, type ReplyFormat } from "@meatspace/shared";
import { useEffect, useState, useSyncExternalStore } from "react";
import { api, errorText, putJson } from "../api";
import { POLL_MS } from "../spaces/spaces";
import { usePolled } from "../usePolled";
import { applyTheme } from "./theme";

const URL = "/api/settings/replies";
const parse = (body: unknown) => Replies.parse(body);

/** The theme shown, by id, the same wherever it's read. */
let theme = "now";
let applied = "";
const listeners = new Set<() => void>();

export function showReplyTheme(id: string, themes: CustomTheme[]) {
  const made = themes.find((t) => t.id === id);
  const key = JSON.stringify(made ?? id);
  // Until one is chosen the page isn't marked at all.
  if (key === applied || (!applied && id === "now")) return;
  applied = key;
  theme = id;
  applyTheme(document.documentElement, id, made);
  for (const changed of listeners) changed();
}

const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => listeners.delete(changed);
};

export const useReplyTheme = () =>
  useSyncExternalStore(
    subscribe,
    () => theme,
    () => theme,
  );

/** The reply settings and themes, kept by the server, and the theme that's on put on the page. */
export function useReplies() {
  const { value, refresh } = usePolled(URL, parse, POLL_MS);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (value) showReplyTheme(value.theme, value.themes);
  }, [value]);
  const send = (request: Promise<unknown>) => {
    setError(undefined);
    return request.catch((e) => setError(errorText(e))).finally(refresh);
  };
  const save = (change: { format?: ReplyFormat; theme?: string }) => {
    // The look changes at the click, not at the server's answer.
    if (change.theme) showReplyTheme(change.theme, value?.themes ?? []);
    void send(putJson(URL, change));
  };
  const savePrompt = (prompt: string) => putJson(`${URL}/prompt`, { prompt }).then(refresh);
  const remove = (id: string) => api(`${URL}/themes/${encodeURIComponent(id)}`, { method: "DELETE" }).then(refresh);
  return { replies: value, save, savePrompt, remove, error };
}
