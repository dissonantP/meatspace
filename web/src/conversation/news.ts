import { type AgentSession, type ChatItem, isQuiet, withoutQuietToken } from "@meatspace/shared";
import type { SessionView } from "../sessionStream";
import type { Seen } from "./controller";
import { speakable } from "./speakable";

const textOf = (item: Extract<ChatItem, { kind: "message" }>) =>
  item.content.map((b) => (b.type === "text" ? b.text : "")).join("");

/** When the newest item the chat already had appeared: only what comes after it is read. */
export const markOf = (items: SessionView["items"]) =>
  items.reduce((mark, { at }) => (at && at > mark ? at : mark), "");

/**
 * The agent's replies, errors and notices since `mark`, as they're to be said. A reply is read once
 * it's whole: something follows it, or the turn is over. One flagged as having nothing new isn't read.
 */
export function newsOf(items: SessionView["items"], session: AgentSession | undefined, mark: string): Seen["news"] {
  return items.flatMap(({ item, history, at }, i): Seen["news"] => {
    if (history || !at || at <= mark) return [];
    if (item.kind === "error") return [{ id: `${at} ${i}`, text: `Error. ${speakable(item.message)}` }];
    if (item.kind === "notice") return [{ id: `${at} ${i}`, text: speakable(item.notice.title) }];
    if (item.kind !== "message" || item.role !== "agent") return [];
    if (i === items.length - 1 && (session?.state === "running" || session?.ownTurn)) return [];
    const said = textOf(item);
    if (item.quiet && isQuiet(said)) return [];
    const text = speakable(withoutQuietToken(said));
    return text ? [{ id: `${at} ${i}`, text, reply: true }] : [];
  });
}
