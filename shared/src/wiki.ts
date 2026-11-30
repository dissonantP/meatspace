import { z } from "zod";

/**
 * Wiki links between docs: `[[name]]`, where `name` is a doc's path in its space's folder without
 * `.md` (as in SilverBullet), optionally with a label (`[[name|label]]`), a header (`#`) or a
 * position (`@`) after it. A link to a doc in another space puts that space's path from Home first
 * (its name and those of the spaces above it, below Home; just "Home" for Home): `[[GitHub repos/Meatspace:notes/plan]]`.
 */

/** A wiki link's page, as written inside `[[...]]`: without its label, header or position, or a leading `/`. */
export const wikiTarget = (inner: string) =>
  (inner.split("|")[0] as string)
    .replace(/[#@].*$/, "")
    .trim()
    .replace(/^\/+/, "");

/**
 * The doc a link's target leads to among `docs`: the doc with that path, else the first (by name) whose
 * last part is the target, so a link to a page by its name alone still leads to it in a folder.
 */
export function resolveWikiLink(target: string, docs: readonly string[]): string | undefined {
  if (docs.includes(target)) return target;
  if (target.includes("/")) return undefined;
  return docs.filter((d) => d.endsWith(`/${target}`)).sort()[0];
}

/** The wiki links in `text` (plain text, not Markdown source): where each starts and ends, its inner text and target. */
export function wikiLinksInText(text: string) {
  return [...text.matchAll(/\[\[([^\][\n]+)\]\]/g)].flatMap((m) => {
    const inner = m[1] as string;
    const target = wikiTarget(inner);
    return target ? [{ start: m.index, end: m.index + m[0].length, inner, target }] : [];
  });
}

/** Every space's docs, for following links across spaces (GET /api/doc-index): spaces in tree order, each with a folder here. */
export const DocIndex = z.array(
  z.object({ id: z.string(), name: z.string(), path: z.string(), docs: z.array(z.string()) }),
);
export type DocIndex = z.infer<typeof DocIndex>;

/** A doc in a space. */
export const DocRef = z.object({ space: z.string(), spacePath: z.string(), doc: z.string() });
export type DocRef = z.infer<typeof DocRef>;

/** Where a link leads: a doc in a space, or the doc it would make there (`exists` false). */
export type LinkPlace = { space: string; doc: string; exists: boolean };

/**
 * Where the link `target`, in a doc in the space `from`, leads: with a space's path first (`Space:doc`),
 * a doc in that space; otherwise a doc in `from`. Undefined when `from` isn't in the index.
 */
export function resolveLink(target: string, from: string, index: DocIndex): LinkPlace | undefined {
  for (let i = target.indexOf(":"); i > 0; i = target.indexOf(":", i + 1)) {
    const space = index.find((s) => s.path === target.slice(0, i));
    const doc = wikiTarget(target.slice(i + 1));
    if (!space || !doc) continue;
    const found = resolveWikiLink(doc, space.docs);
    return { space: space.id, doc: found ?? doc, exists: !!found };
  }
  const own = index.find((s) => s.id === from);
  if (!own) return undefined;
  const found = resolveWikiLink(target, own.docs);
  return { space: from, doc: found ?? target, exists: !!found };
}

/** What a link from a doc in `from` to `doc` in `space` says: the doc's path, after its space's path if it's another. */
export function linkText(space: string, doc: string, from: string, index: DocIndex) {
  if (space === from) return doc;
  return `${index.find((s) => s.id === space)?.path ?? space}:${doc}`;
}
