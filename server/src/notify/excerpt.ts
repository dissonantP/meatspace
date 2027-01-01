import { partsAsText, plainReply } from "@meatspace/shared";

const MOST = 180;
/** How much of a reply is read at all: some of these patterns take a long while on a long text made to slow them. */
const READ = 8000;

/** The start of a reply as a notification shows it: one line of plain words, no markup. Empty when it says nothing. */
export function excerpt(reply: string): string {
  const words = partsAsText(plainReply(reply.slice(0, READ)))
    .replace(/^ {0,3}(```|~~~)[\s\S]*?(^ {0,3}\1.*$|(?![\s\S]))/gm, " ")
    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:(?:#{1,6}|[-*+])[ \t]+|>[ \t]*|\|?[-:| ]{3,}$)/gm, "")
    .replace(/\*\*|__|`/g, "")
    // Control characters, and those that turn text around.
    .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const letters = Array.from(words);
  return letters.length > MOST
    ? `${letters
        .slice(0, MOST - 1)
        .join("")
        .trimEnd()}…`
    : words;
}
