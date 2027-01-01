import { segments } from "./blocks";
import { readParts } from "./read";
import { partText } from "./schema";

/** A reply with each block of parts written out as plain Markdown. A block that can't be read stays as it is. */
export function partsAsText(reply: string): string {
  if (!reply.includes("openui")) return reply;
  return segments(reply)
    .map((s) => {
      if ("text" in s) return s.text;
      const parts = readParts(s.source);
      return parts ? parts.map(partText).join("\n\n") : s.fence;
    })
    .join("");
}
