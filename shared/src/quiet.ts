import { CODE, withoutStyling } from "./styling";

/** What an agent starts a reply with when it has nothing new and there's no reason to show it. */
export const QUIET_TOKEN = "<nothing-new/>";

/** What an agent ends a chat reply with to say whether it's stuck until the user does something here. */
export const NEEDS_YOU_TOKEN = "<needs-you/>";
export const NEEDS_NOTHING_TOKEN = "<needs-nothing/>";

const TOKENS = [QUIET_TOKEN, NEEDS_YOU_TOKEN, NEEDS_NOTHING_TOKEN];
const WHOLE = /<(?:nothing-new|needs-you|needs-nothing)\s*\/>/g;
/** A marker with nothing after it but closing tags. */
const AT_END = /<(needs-you|needs-nothing)\s*\/>(?:\s|<\/[a-z0-9]+>)*$/;

export type Marker = "you" | "nothing";

/** What a whole reply says of whether the user is needed: only at its very end, outside code and quotes. */
export function markerOf(reply: string): Marker | undefined {
  const tail = reply.split(CODE).at(-1) as string;
  const found = AT_END.exec(tail);
  if (!found) return undefined;
  const line = tail.slice(tail.lastIndexOf("\n", found.index) + 1, found.index);
  if (line.trimStart().startsWith(">")) return undefined;
  return found[1] === "needs-you" ? "you" : "nothing";
}

/** An agent's message as another agent gets it: without the marker it may have ended with. */
export const withoutEndMarker = (text: string) =>
  markerOf(text) ? text.replace(/<needs-(?:you|nothing)\s*\/>(?=(?:\s|<\/[a-z0-9]+>)*$)/, "").trimEnd() : text;

/** A text as shown: without the tokens outside code, including one only half streamed in at its end. */
export function withoutMarkers(text: string): string {
  const parts = text.split(CODE).map((part, i) => (i % 2 ? part : part.replace(WHOLE, "")));
  const last = parts.length - 1;
  const tail = parts[last] as string;
  const open = tail.lastIndexOf("<");
  // A lone "<" is left alone unless it's all there is.
  if (
    open >= 0 &&
    TOKENS.some((t) => t.startsWith(tail.slice(open))) &&
    (tail.length - open > 1 || text.trim() === "<")
  )
    parts[last] = tail.slice(0, open);
  return parts.join("").trimStart();
}

/** Whether a text ends by asking something. */
export const asks = (text: string) => withoutStyling(withoutMarkers(text)).trimEnd().endsWith("?");

/** Whether a whole reply is flagged: it starts with the token, and neither asks something nor says the user is needed. */
export const isQuiet = (reply: string) =>
  reply.trimStart().startsWith(QUIET_TOKEN) && !asks(reply) && markerOf(reply) !== "you";

/** Whether a reply still streaming in is flagged, or may turn out to be. Its end isn't known yet. */
export const mayBeQuiet = (reply: string) =>
  QUIET_TOKEN.startsWith(reply.trim()) || reply.trimStart().startsWith(QUIET_TOKEN);

/** An agent's reply as plain Markdown, without the tokens or its styling: how everything but the chat itself reads one. */
export const plainReply = (text: string) => withoutStyling(withoutMarkers(text));
