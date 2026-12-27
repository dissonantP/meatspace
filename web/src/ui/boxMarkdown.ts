import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

/**
 * Markdown leaves what's inside a block of HTML alone until a blank line, which an agent's box often lacks (task 466).
 * This reads such a block again with the same parser, its block syntax off, so links, bold and code show. Its tags come
 * out as HTML nodes, so they're sanitized with the rest.
 */

type Node = { type: string; value?: string; url?: string; children?: Node[] };

/** The syntax that makes blocks: with it off, a block of HTML reads as one run of text and tags. */
const BLOCKS = [
  "blockQuote",
  "codeFenced",
  "codeIndented",
  "definition",
  "gfmFootnoteDefinition",
  "headingAtx",
  "htmlFlow",
  "list",
  "setextUnderline",
  "table",
  "tasklistCheck",
  "thematicBreak",
];

const inline = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(function () {
    const data = this.data();
    data.micromarkExtensions = [...(data.micromarkExtensions ?? []), { disable: { null: BLOCKS } }];
  });

/**
 * What stays as written: code and preformatted text, and a link written as HTML, whose text would otherwise get a link
 * of its own if it looks like an address. Each to its closing tag or the end.
 */
const VERBATIM = /<(pre|code|a)(?=[\s/>])[\s\S]*?(?:<\/\1\s*>|$)/gi;
/** The tag that holds a verbatim stretch's place while the rest is read. */
const KEPT = /<ms-kept-(\d+)\/>/g;

const isPlain = (node: Node) => node.type === "text" || node.type === "html";

/** The block's inline nodes, or none when there's no Markdown in it and it can stay as it is. */
function marked(source: string): Node[] | undefined {
  const kept: string[] = [];
  const held = source.replace(VERBATIM, (part) => `<ms-kept-${kept.push(part) - 1}/>`);
  // Spaces at a line's end would be a line break, which HTML doesn't have.
  const tree = inline.parse(held.replace(/[ \t]+(?=\r?\n)/g, "")) as unknown as Node;
  const restore = (node: Node) => {
    for (const key of ["value", "url"] as const)
      node[key] &&= node[key].replace(KEPT, (tag, i: string) => kept[Number(i)] ?? tag);
    node.children?.forEach(restore);
  };
  restore(tree);
  const nodes = (tree.children ?? []).flatMap((block, i) => [
    ...(i ? [{ type: "text", value: "\n" }] : []),
    ...(block.children ?? [block]),
  ]);
  return nodes.every(isPlain) ? undefined : nodes;
}

/** Where a block of HTML can stand; elsewhere it's inside text, whose Markdown is already read. */
const HOLDS_BLOCKS = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

export const remarkBoxMarkdown = () => (tree: unknown) => {
  const walk = (node: Node) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child): Node[] => {
      if (child.type !== "html") {
        walk(child);
        return [child];
      }
      const nodes = HOLDS_BLOCKS.has(node.type) && marked(child.value ?? "");
      return nodes ? [{ type: "box", children: nodes }] : [child];
    });
  };
  walk(tree as Node);
};

/**
 * Keeps the block's pieces together on their way to HTML, which would put a line break, seen as a space, between
 * pieces that stand on their own. The nested root is flattened by `rehypeRaw`.
 */
export const boxHandlers = {
  box: (state: { all: (node: never) => unknown[] }, node: never) => ({ type: "root", children: state.all(node) }),
};
