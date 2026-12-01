import { FRONTMATTER } from "../instructionFile";

/** A doc's frontmatter (kept as it is, out of the editor) and the Markdown after it. */
export function splitFrontmatter(text: string): { front: string; body: string } {
  const front = FRONTMATTER.exec(text)?.[0] ?? "";
  return { front, body: text.slice(front.length) };
}

/**
 * The editor writes `[[name]]` as `\[\[name]]`, escaping what's inside too, since to it they're plain
 * brackets; this puts wiki links back as they were typed.
 */
export const keepWikiLinks = (markdown: string) =>
  markdown.replace(/\\\[\\\[((?:[^\]\n\\]|\\.)+?)\]\]/g, (_, inner: string) => `[[${inner.replace(/\\(.)/g, "$1")}]]`);

/** The editor writes a `[ ]` or `[x]` in a table cell as `\[ ]`; this puts it back as it was typed. */
export const keepCheckboxes = (markdown: string) => markdown.replace(/\\\[([ xX])\]/g, "[$1]");
