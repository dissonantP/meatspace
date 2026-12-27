import { isStyled, STYLE_TAG, STYLE_TAGS, withoutStyling } from "@meatspace/shared";
import type { Element, ElementContent, Root, RootContent, Text } from "hast";
import type { Options as Schema } from "rehype-sanitize";
import { defaultSchema } from "rehype-sanitize";
import { filterStyle, type Ground, type Place } from "./styleFilter";

/** An agent's HTML in its Markdown: the plugins that make it safe to show, for ./Markdown.tsx. */

/** Colors that follow the scheme, as classes (markdown.css has them under `ms-say-`). */
const NAMED = ["ok", "bad", "warn", "muted"];
const named = ["className", ...NAMED] as [string, ...string[]];
/** Footnotes' own links. Any other id could be one of the App's. */
const footnoteId = ["id", /^user-content-fn/] as [string, RegExp];

/** What's kept of the markup. A style is kept whole here and filtered by `rehypeStyles`. */
export const SCHEMA: Schema = {
  ...defaultSchema,
  tagNames: [...STYLE_TAGS, "input", "img"],
  clobber: [],
  strip: [],
  attributes: {
    a: [
      "href",
      "dataFootnoteRef",
      "dataFootnoteBackref",
      "ariaDescribedBy",
      footnoteId,
      ["className", "data-footnote-backref"],
    ],
    code: [["className", /^language-./, ...NAMED]],
    h2: [named, footnoteId],
    img: ["src", "alt"],
    input: [["disabled", true], ["type", "checkbox"], "checked"],
    li: [["className", "task-list-item", ...NAMED], footnoteId],
    ol: ["start", ["className", "contains-task-list", ...NAMED]],
    ul: [["className", "contains-task-list", ...NAMED]],
    section: ["dataFootnotes", ["className", "footnotes", ...NAMED]],
    td: ["align", "colSpan", "rowSpan"],
    th: ["align", "colSpan", "rowSpan"],
    details: ["open"],
    "*": ["style", named],
  },
};

/** Before the HTML is parsed: only the listed tags are markup; `<your-id>`, `Array<T>` or `<script>` stay the text they are. */
export const rehypeKnownTags = () => (tree: Root) => {
  const walk = (node: Root | Element) => {
    // Markdown's own heading for footnotes, hidden by a class that no message may use.
    node.children = (node.children as RootContent[]).filter(
      (c) => c.type !== "element" || c.properties.id !== "footnote-label",
    ) as ElementContent[];
    for (const child of node.children) {
      if (child.type === "raw") {
        let at = 0;
        let value = "";
        for (const tag of child.value.matchAll(STYLE_TAG)) {
          value += child.value.slice(at, tag.index).replaceAll("<", "&lt;") + tag[0];
          at = tag.index + tag[0].length;
        }
        child.value = value + child.value.slice(at).replaceAll("<", "&lt;");
        // A box read as Markdown (boxMarkdown.ts) is a root of its own inside the tree.
      } else if (child.type === "element" || (child.type as string) === "root") walk(child as Element);
    }
  };
  walk(tree);
};

const hasContent = (node: Element): boolean =>
  node.children.some((c) =>
    c.type === "element"
      ? ["img", "input", "br", "hr", "li", "details", "summary", "q"].includes(c.tagName) || hasContent(c)
      : /\S/.test("value" in c ? c.value : ""),
  );

const hasLink = (node: Element): boolean =>
  node.children.some((c) => c.type === "element" && (["a", "img"].includes(c.tagName) || hasLink(c)));
/** The backgrounds elements have by themselves (markdown.css). */
const OWN: Record<string, { ground: Ground; back: string }> = {
  mark: { ground: "scheme", back: "var(--sc-amber)" },
  pre: { ground: "page", back: "var(--sunk)" },
};

/** What may be in a link: with a box in it, a link's own look wouldn't show around all that's clickable. */
const IN_LINK = "abbr b br cite code del em i img ins kbd mark q s samp small span strong sub sup u var".split(" ");
/** Characters that show: not spaces, nor letters and symbols that are drawn as nothing. */
const SHOWS = /(?![\u115f\u1160\u2800\u3164\uffa0])[\p{L}\p{N}\p{P}\p{S}]/u;
const shows = (node: ElementContent): boolean =>
  node.type === "text"
    ? SHOWS.test(node.value)
    : node.type === "element" && (node.tagName === "img" ? !!node.properties.src : node.children.some(shows));

/** After sanitizing: a link is a run of text that can be seen. Blocks in one become lines of it; one with nothing to see is no link. */
export const rehypeLinks = () => (tree: Root) => {
  const lines = (node: Element) => {
    node.children = node.children.flatMap((child, i): ElementContent[] => {
      if (child.type !== "element") return [child];
      lines(child);
      if (IN_LINK.includes(child.tagName)) return [child];
      const line: Element = { type: "element", tagName: "span", properties: {}, children: child.children };
      return i < node.children.length - 1
        ? [line, { type: "element", tagName: "br", properties: {}, children: [] }]
        : [line];
    });
  };
  const walk = (node: Root | Element) => {
    for (const child of node.children) {
      if (child.type !== "element") continue;
      if (child.tagName !== "a") walk(child);
      else if (shows(child)) lines(child);
      else Object.assign(child, { tagName: "span", properties: {}, children: [] });
    }
  };
  walk(tree);
};

/** After sanitizing: filters each style, on the background it sits on. Links and what's in them keep their own look. */
export const rehypeStyles = () => (tree: Root) => {
  const walk = (node: Root | Element, place: Place, inLink: boolean) => {
    for (const child of node.children) {
      if (child.type !== "element") continue;
      const { style, className, ...properties } = child.properties;
      const link = inLink || child.tagName === "a";
      const classes = (Array.isArray(className) ? className : []).map(String);
      const names = classes.filter((c) => NAMED.includes(c));
      const kept = classes.filter((c) => !NAMED.includes(c));
      const own = OWN[child.tagName];
      const { under, back, tints, faded } = place;
      const filtered =
        !link && typeof style === "string"
          ? filterStyle(style, {
              ...place,
              own: own?.ground,
              empty: !["li", "details", "summary", "q"].includes(child.tagName) && !hasContent(child),
              linked: hasLink(child),
            })
          : { style: "", ground: own?.ground ?? under, back: undefined, tints, faded };
      if (filtered.ground === "page" && !link) kept.push(...names.map((c) => `ms-say-${c}`));
      if (filtered.ground !== "page" && under === "page") kept.push("ms-say-painted");
      child.properties = {
        ...properties,
        ...(kept.length && { className: kept }),
        ...(filtered.style && { style: filtered.style }),
      };
      const inside = { under: filtered.ground, back: filtered.back ?? own?.back ?? back, tints: filtered.tints };
      walk(child, { ...inside, faded: filtered.faded }, link);
    }
  };
  walk(tree, { under: "page", back: "var(--bg)" }, false);
};

const MAX_DEPTH = 60;

/** Past this many levels, only the text: a browser can fail on a message nested thousands deep. */
export const rehypeShallow = () => (tree: Root) => {
  const textIn = (nodes: (RootContent | ElementContent)[]): Text => {
    const left = [...nodes].reverse();
    let value = "";
    for (let node = left.pop(); node; node = left.pop()) {
      if (node.type === "text") value += node.value;
      else if (node.type === "element") for (const c of [...node.children].reverse()) left.push(c);
    }
    return { type: "text", value };
  };
  const walk = (node: Root | Element, depth: number) => {
    if (depth === MAX_DEPTH) node.children = [textIn(node.children)];
    else for (const child of node.children) if (child.type === "element") walk(child, depth + 1);
  };
  walk(tree, 0);
};

const PARTIAL = /<\/?([a-z][a-z0-9]*)?(\s[^<>]*)?$/;

/** `text` without a tag at its end that's still coming in, which would flash as text. */
export function withoutPartialTag(text: string): string {
  const [tag, name = "", attributes] = PARTIAL.exec(text) ?? [];
  if (!tag || (text.split("`").length - 1) % 2) return text;
  const known = attributes ? STYLE_TAGS.includes(name) : STYLE_TAGS.some((t) => t.startsWith(name));
  return known ? text.slice(0, -tag.length) : text;
}

const MAX_LENGTH = 60_000;
const MAX_TAGS = 3000;
/** Tags in tags; deeper, drawing them can run out of stack. */
const MAX_OPEN = 300;

function isSmall(text: string) {
  if (text.length > MAX_LENGTH) return false;
  let tags = 0;
  let open = 0;
  for (const [, close, name = ""] of text.matchAll(STYLE_TAG)) {
    if (name !== "br" && name !== "hr") open = Math.max(0, open + (close ? -1 : 1));
    if (++tags > MAX_TAGS || open > MAX_OPEN) return false;
  }
  return true;
}

/** What to draw of a reply and whether with its styling: one so big that styling it could freeze the App goes without. */
export function styledText(text: string, streaming: boolean): { shown: string; html: boolean } {
  const shown = streaming ? withoutPartialTag(text) : text;
  if (!isStyled(shown)) return { shown, html: false };
  return isSmall(shown) ? { shown, html: true } : { shown: withoutStyling(shown), html: false };
}
