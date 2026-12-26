import { withoutStyling } from "@meatspace/shared";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

type Node = { type: string; value?: string; alt?: string; children?: Node[] };

/** A reply's Markdown as it should be said: no markup, code blocks, addresses or folders. */
export function speakable(markdown: string): string {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(withoutStyling(markdown)) as unknown as Node;
  return say(tree)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

function say(node: Node): string {
  const inside = (between = "") => (node.children ?? []).map(say).filter(Boolean).join(between);
  switch (node.type) {
    case "text":
      return plain(node.value ?? "");
    case "inlineCode":
      return plain(node.value ?? "");
    case "code":
      return "Code left out.\n";
    case "html":
    case "definition":
    case "footnoteReference":
      return "";
    case "image":
      return node.alt ? `Picture: ${node.alt}` : "A picture.";
    case "break":
      return "\n";
    case "tableRow":
      return `${inside(", ")}\n`;
    case "heading":
    case "paragraph":
      return `${stop(inside())}\n`;
    case "listItem":
    case "blockquote":
    case "list":
    case "table":
    case "root":
      return inside("\n");
    default:
      return inside();
  }
}

/** A line ends as a sentence, so the voice pauses there. */
const stop = (line: string) => (/[.!?:;,]$/.test(line.trim()) || !line.trim() ? line : `${line.trim()}.`);

const URL = /\b(?:https?:\/\/|www\.)\S+?(?=[.,;:!?)\]]?(?:\s|$))/g;
/** Folders in front of a name: `/a/b/c.ts`, `~/x/y`, `src/chat/Chat.tsx:12`. Not "and/or" or "24/7". */
const PATH =
  /(?<![\w.])(?:(?:~|\.{1,2})?\/(?:[\w.@-]+\/)*|(?:[\w@-]+\/){2,}|[\w@-]+\/(?=[\w-]+\.[a-z]{1,5}\b))([\w@-]+(?:\.[\w-]+)*)\/?(?::\d+(?::\d+)?)?/gi;
/** Commit hashes and ids, which are noise read out. */
const HASH = /\b(?=[0-9a-f-]*\d)(?=[0-9a-f-]*[a-f])[0-9a-f]{7,}(?:-[0-9a-f]{4,})*\b/g;

function plain(text: string): string {
  return text.replace(URL, "a link").replace(PATH, "$1").replace(HASH, "an id");
}

/** The text in pieces short enough for the phone's voice, which gives up on long ones: by sentence. */
export function pieces(text: string, max = 220): string[] {
  return text.split("\n").flatMap((line) => {
    const sentences = line.match(/.+?(?:[.!?](?=\s)|$)/g) ?? [];
    const out: string[] = [];
    for (const sentence of sentences.map((s) => s.trim()).filter(Boolean)) {
      for (const part of sentence.match(new RegExp(`.{1,${max}}(?:\\s|$)|\\S{1,${max}}`, "g")) ?? []) {
        const last = out.at(-1);
        if (last && last.length + part.length < max) out[out.length - 1] = `${last} ${part.trim()}`;
        else out.push(part.trim());
      }
    }
    return out;
  });
}
