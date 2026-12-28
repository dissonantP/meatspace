import { Replies, type ReplyFormat, type ReplyTheme } from "@meatspace/shared";
import { useEffect, useState, useSyncExternalStore } from "react";
import { errorText, putJson } from "../api";
import { POLL_MS } from "../spaces/spaces";
import { usePolled } from "../usePolled";

const URL = "/api/settings/replies";
const parse = (body: unknown) => Replies.parse(body);

/** The theme shown, the same wherever it's read. */
let theme: ReplyTheme = "now";
const listeners = new Set<() => void>();

export function showReplyTheme(next: ReplyTheme) {
  if (next === theme) return;
  theme = next;
  document.documentElement.dataset.replyTheme = next;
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

/** The reply settings, kept by the server, and the theme among them put on the page. */
export function useReplies() {
  const { value, refresh } = usePolled(URL, parse, POLL_MS);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (value) showReplyTheme(value.theme);
  }, [value]);
  const save = (change: { format?: ReplyFormat; theme?: ReplyTheme }) => {
    setError(undefined);
    // The look changes at the click, not at the server's answer.
    if (change.theme) showReplyTheme(change.theme);
    void putJson(URL, change)
      .catch((e) => setError(errorText(e)))
      .finally(refresh);
  };
  return { replies: value, save, error };
}
