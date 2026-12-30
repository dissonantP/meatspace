import {
  type AgentSession,
  type acp,
  type ChatItem,
  type DeliveredEntry,
  SessionEvent,
  type SpaceInboxEntry,
} from "@meatspace/shared";
import { useEffect, useState } from "react";
import { atLink } from "./linked/address";
import { useRestarts } from "./serverRestart";

export type SessionView = {
  session?: AgentSession;
  items: { history: boolean; item: ChatItem; at?: string }[];
  commands: acp.AvailableCommand[];
  /** What waits for a space's agent, oldest first; only a space's agent's stream sends it. */
  queue: SpaceInboxEntry[];
  /** What was delivered to a space's agent from its inbox, oldest first, like `queue`. */
  delivered: DeliveredEntry[];
  /** After a reset, the new chat as it arrives; it replaces `items` with the `session` that ends it. */
  next?: SessionView["items"];
};

const EMPTY: SessionView = { items: [], commands: [], queue: [], delivered: [] };

/** Applies events to a view, copying its items once however many there are. */
export function applyEvents(view: SessionView, events: SessionEvent[]): SessionView {
  let v = view;
  let items: SessionView["items"] | undefined;
  for (const event of events) {
    // The chat shown stays until the new one is whole, so a reload never shows an empty chat.
    if (event.type === "reset") {
      v = { ...v, items: items ?? v.items, next: [] };
      items = v.next;
    } else if (event.type === "session") {
      if (v.next) {
        v = { ...v, items: v.next, next: undefined, session: event.session };
        items = undefined;
      } else v = { ...v, items: items ?? v.items, session: event.session };
    } else if (event.type === "commands") v = { ...v, commands: event.commands };
    else if (event.type === "queue" || event.type === "delivered") v = { ...v, [event.type]: event.entries };
    else {
      // Items are copied once, then filled in place; `v.next`, being copied by a reset, is filled the same way.
      if (!v.next && !items) items = [...v.items];
      const target = v.next ?? items;
      if (target) target[event.index] = { history: event.history, item: event.item, ...(event.at && { at: event.at }) };
    }
  }
  if (items && !v.next) v = { ...v, items };
  return v;
}

/**
 * What each opened stream last showed, and the event it was at, so opening it again shows the chat at once and asks only for what's new.
 * A stream opened for another `generation` shows what it had but starts over, as a reload does.
 */
const kept = new Map<string, { view: SessionView; lastEventId?: string; generation: string }>();

/** How long before a refused stream of a linked Meatspace is opened again. */
const RETRY_MS = 3000;

/**
 * Opens a session's event stream at `url` (a session's or a space's agent's `/events`), if there is one yet, and keeps its view. EventSource reconnects by itself with
 * Last-Event-ID; a `reset` (another epoch) rebuilds the view from scratch. Changing `generation`
 * opens a fresh stream, which reloads a dead session. A stream opened before shows what it had at once and
 * resumes from where it was; events arriving together are applied together.
 */
export function useSessionStream(url: string | undefined, generation: unknown): SessionView {
  // A restart can leave a stream closed (a failed reconnect isn't retried): it opens again, from where it was.
  const restarts = useRestarts();
  const [retries, setRetries] = useState(0);
  const [shown, setShown] = useState<{ url?: string; view: SessionView }>({ url, view: EMPTY });
  // Right after a switch, before the effect has run: what was kept (or nothing), never the other chat.
  const view = shown.url === url ? shown.view : (kept.get(url ?? "")?.view ?? EMPTY);

  useEffect(() => {
    void restarts;
    void retries;
    // No session any more (a new conversation): nothing of the old one stays.
    if (!url) return setShown({ url, view: EMPTY });
    const was = kept.get(url);
    const gen = String(generation);
    let current = { view: was?.view ?? EMPTY, lastEventId: was?.generation === gen ? was.lastEventId : undefined };
    setShown({ url, view: current.view });
    const at = atLink(url);
    const source = new EventSource(
      current.lastEventId ? `${at}?lastEventId=${encodeURIComponent(current.lastEventId)}` : at,
    );
    let pending: SessionEvent[] = [];
    // A linked Meatspace that can't be reached refuses the stream, which EventSource then gives up on.
    let again: ReturnType<typeof setTimeout> | undefined;
    if (at !== url)
      source.onerror = () => {
        if (source.readyState === EventSource.CLOSED) again ??= setTimeout(() => setRetries((n) => n + 1), RETRY_MS);
      };
    let lastEventId = current.lastEventId;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      current = { view: applyEvents(current.view, pending), lastEventId };
      pending = [];
      kept.set(url, { ...current, generation: gen });
      setShown({ url, view: current.view });
    };
    source.onmessage = (message) => {
      pending.push(SessionEvent.parse(JSON.parse(message.data)));
      lastEventId = message.lastEventId || lastEventId;
      timer ??= setTimeout(flush);
    };
    return () => {
      source.close();
      clearTimeout(timer);
      clearTimeout(again);
      // What arrived but wasn't shown yet is kept too, so what's kept matches its id.
      if (pending.length) flush();
    };
  }, [url, generation, restarts, retries]);

  return view;
}
