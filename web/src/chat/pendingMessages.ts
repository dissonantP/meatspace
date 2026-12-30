import type { acp, ChatItem, SpaceInboxEntry } from "@meatspace/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "../api";

/** A message you sent, shown from the moment of sending until the stream has the real thing. */
export type PendingMessage = {
  key: number;
  text: string;
  /** Sending, or the send failed (shown with Retry). */
  status: "sending" | "failed";
  error?: string;
  /** How many items the chat had when it was sent: the real message comes after them. */
  base: number;
  /** Once the server has it waiting in the agent's inbox, its entry. */
  entryId?: string;
  /** Posts it; the reply has its inbox entry if it has to wait there. */
  post: () => Promise<Response>;
};

/** How long a posted message may wait for the stream to show it. */
const SETTLE = 5000;

const textOf = (blocks: acp.ContentBlock[]) => blocks.map((b) => (b.type === "text" ? b.text : "")).join("");

/** Whether the stream has `message` by now: as a prompt the agent took (maybe with a preamble or briefing on top), or waiting in the queue. */
export function arrived(message: PendingMessage, items: ChatItem[], queue: SpaceInboxEntry[]): boolean {
  // Sent over a link, its entry there is named after it, under the link's id.
  const { entryId } = message;
  if (entryId && queue.some((e) => e.id === entryId || e.id.endsWith(`.${entryId}`))) return true;
  return items.some(
    (item, i) =>
      i >= message.base &&
      item.kind === "message" &&
      item.role === "user" &&
      textOf(item.content).endsWith(message.text),
  );
}

/**
 * The messages you sent that the stream hasn't shown yet. `send` adds one at once and posts it; it
 * rejects if the post fails (the message stays, failed, to retry or dismiss). One the stream has
 * since shown is dropped.
 */
export function usePendingMessages(items: ChatItem[], queue: SpaceInboxEntry[]) {
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const keys = useRef(0);
  const length = useRef(0);
  length.current = items.length;

  // Dropped once the stream has it.
  useEffect(() => {
    if (pending.some((m) => m.status === "sending" && arrived(m, items, queue)))
      setPending((all) => all.filter((m) => !(m.status === "sending" && arrived(m, items, queue))));
  }, [items, queue, pending]);

  const update = useCallback((key: number, change: Partial<PendingMessage>) => {
    setPending((all) => all.map((m) => (m.key === key ? { ...m, ...change } : m)));
  }, []);

  const run = useCallback(
    async (message: PendingMessage) => {
      update(message.key, { status: "sending", error: undefined });
      try {
        const entry: { id?: string; state?: string } | undefined = await (await message.post())
          .json()
          .catch(() => undefined);
        // Kept to be sent over a link that's down: what waits for it shows it.
        if (entry?.state === "waiting" || entry?.state === "failed")
          return setPending((all) => all.filter((m) => m.key !== message.key));
        update(message.key, { entryId: entry?.id });
        // Whatever the stream shows it as, it has by now; this is for a message it shows as something else.
        setTimeout(
          () => setPending((all) => all.filter((m) => m.key !== message.key || m.status === "failed")),
          SETTLE,
        );
      } catch (e) {
        update(message.key, { status: "failed", error: errorText(e) });
        throw e;
      }
    },
    [update],
  );

  const send = useCallback(
    (text: string, post: PendingMessage["post"]) => {
      const message: PendingMessage = { key: keys.current++, text, status: "sending", base: length.current, post };
      setPending((all) => [...all, message]);
      return run(message);
    },
    [run],
  );

  return {
    pending,
    send,
    retry: (message: PendingMessage) => run(message).catch(() => {}),
    dismiss: (key: number) => setPending((all) => all.filter((m) => m.key !== key)),
  };
}
