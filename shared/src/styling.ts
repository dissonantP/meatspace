import { partsAsText } from "./parts/text";

/**
 * Styled messages: an agent's chat reply is Markdown with these HTML tags mixed in, and inline CSS on them. This is
 * the one list of tags: the chat renders them (the web's ui/styled), and everywhere else takes them out. Lowercase
 * only, so `Array<T>` or `<your-id>` stays the text it is.
 */
const INLINE_TAGS = "span mark b strong i em u s del ins small sub sup kbd code a abbr q cite br summary".split(" ");
const BLOCK_TAGS =
  "div p section article aside header footer h1 h2 h3 h4 h5 h6 ul ol li dl dt dd blockquote pre table caption thead tbody tfoot tr th td hr figure figcaption details".split(
    " ",
  );
export const STYLE_TAGS: readonly string[] = [...INLINE_TAGS, ...BLOCK_TAGS];

/** Code fences and spans, where markup is being talked about rather than used. */
export const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/;

/** One whole tag of the list. Neither its quotes nor the rest of it hold a `<`, so a search never runs on past the next one. */
export const STYLE_TAG = new RegExp(`<(/?)(${STYLE_TAGS.join("|")})(?=[\\s/>])(?:"[^"<]*"|'[^'<]*'|[^<>"'])*>`, "g");

export const isStyled = (text: string) => text.split(CODE).some((part, i) => !(i % 2) && part.search(STYLE_TAG) >= 0);

const BLOCKS = new Set(BLOCK_TAGS);
const HREF = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/;
/** The end of a line that holds only a list item's marker so far. */
const MARKER = /(?:^|\n)[ \t>]*(?:[-*+]|\d+[.)])[ \t]+$/;

/**
 * A reply as plain Markdown, for wherever its styling doesn't show: without the tags, each block on lines of its own,
 * its links and list items as Markdown's, and its ready-made parts (./parts) written out. Code stays as it is.
 */
export function withoutStyling(reply: string): string {
  const text = partsAsText(reply);
  if (!isStyled(text)) return text;
  /** The end of what's written so far, and what its last line starts with ("|" is a table's row). */
  let tail = "";
  let start = "";
  /** Where the link that's open goes. */
  let href: string | undefined;
  const wrote = (added: string) => {
    const line = added.lastIndexOf("\n") + 1;
    if (line) start = "";
    start ||= added.slice(line).trimStart().charAt(0);
    tail = (tail + added.slice(-40)).slice(-40);
    return added;
  };
  const instead = (tag: string, name: string, close: boolean) => {
    if (name === "a") {
      const end = href === undefined ? "" : `](${href})`;
      const [, ...found] = (!close && HREF.exec(tag)) || [];
      href = found
        .find((v) => v)
        ?.replace(/\s/g, encodeURIComponent)
        .replaceAll("(", "%28")
        .replaceAll(")", "%29");
      return href === undefined ? end : `${end}[`;
    }
    if (name === "td" || name === "th") return close ? " " : "";
    if (name !== "br" && !BLOCKS.has(name)) return "";
    if (start === "|" || href !== undefined) return " ";
    if (name === "br") return "\n";
    if (name === "li") return close ? "" : "\n- ";
    return MARKER.test(tail) ? "" : "\n\n";
  };
  const plain = text
    .split(CODE)
    .map((part, i) => {
      if (i % 2) return wrote(part);
      let out = "";
      let at = 0;
      for (const m of part.matchAll(STYLE_TAG)) {
        out += wrote(part.slice(at, m.index));
        out += wrote(instead(m[0], m[2] as string, !!m[1]));
        at = m.index + m[0].length;
      }
      return (out + wrote(part.slice(at))).replace(/(?<![ \t])[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
    })
    .join("");
  return (href === undefined ? plain : `${plain}](${href})`).trim();
}
