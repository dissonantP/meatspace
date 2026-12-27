import { CODE, withoutStyling } from "./styling";

/** What an agent starts a reply with when it has nothing new and there's no reason to show it. */
export const QUIET_TOKEN = "<nothing-new/>";

/** Whether a text ends by asking something. */
export const asks = (text: string) => withoutStyling(text).trimEnd().endsWith("?");

/** Whether a whole reply is flagged: it starts with the token, and doesn't end by asking something. */
export const isQuiet = (reply: string) => reply.trimStart().startsWith(QUIET_TOKEN) && !asks(reply);

/** Whether a reply still streaming in is flagged, or may turn out to be. Its end isn't known yet. */
export const mayBeQuiet = (reply: string) =>
  QUIET_TOKEN.startsWith(reply.trim()) || reply.trimStart().startsWith(QUIET_TOKEN);

/** A text as shown: without the token outside code, including one only half streamed in at its end. */
export function withoutQuietToken(text: string): string {
  const parts = text.split(CODE).map((part, i) => (i % 2 ? part : part.replaceAll(QUIET_TOKEN, "")));
  const last = parts.length - 1;
  const tail = parts[last] as string;
  const open = tail.lastIndexOf("<");
  // A lone "<" is left alone unless it's all there is.
  if (open >= 0 && QUIET_TOKEN.startsWith(tail.slice(open)) && (tail.length - open > 1 || text.trim() === "<"))
    parts[last] = tail.slice(0, open);
  return parts.join("").trimStart();
}

/** An agent's reply as plain Markdown, without the token or its styling: how everything but the chat itself reads one. */
export const plainReply = (text: string) => withoutStyling(withoutQuietToken(text));
