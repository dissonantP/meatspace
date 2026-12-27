import { type Document, isMap, parseDocument } from "yaml";

export class FrontmatterError extends Error {}

const FRONTMATTER = /^---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m;

/**
 * For Markdown files that start with YAML frontmatter between `---` lines (roles, items).
 * Splits the file into its frontmatter, as a YAML document (so comments, field order and unknown
 * fields survive a save), its fields as plain data, and the rest of the file as it is.
 */
export function parseFrontmatter(text: string): { doc: Document; data: Record<string, unknown>; body: string } {
  const match = FRONTMATTER.exec(text);
  if (!match || match.index > 0) throw new FrontmatterError("no frontmatter (the file must start with ---)");
  const raw = match[1] ?? "";
  let doc = parseDocument(raw);
  // Claude Code is lenient: on invalid YAML it quotes the plain top-level values and tries again
  // (e.g. `description: Foo: bar`). A save then writes them quoted, which is valid YAML.
  if (doc.errors.length) {
    const retry = parseDocument(quotePlainValues(raw));
    if (!retry.errors.length) doc = retry;
  }
  if (doc.errors.length) throw new FrontmatterError(`frontmatter: ${doc.errors[0]?.message}`);
  if (doc.contents !== null && !isMap(doc.contents)) throw new FrontmatterError("frontmatter must be a mapping");
  return { doc, data: (doc.toJS() ?? {}) as Record<string, unknown>, body: text.slice(match[0].length) };
}

const PLAIN_VALUE = /^([A-Za-z0-9_-]+):[ \t]+([^\s"'[{|>&*!#%@`](?:.*[^ \t])?)[ \t]*$/;

/** Wraps each unquoted top-level `key: value` value in double quotes. */
function quotePlainValues(yaml: string): string {
  return yaml
    .split(/\r?\n/)
    .map((line) => {
      const m = PLAIN_VALUE.exec(line);
      return m ? `${m[1]}: ${JSON.stringify(m[2])}` : line;
    })
    .join("\n");
}
