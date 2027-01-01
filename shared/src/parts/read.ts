import { createParser, type ElementNode, isElementNode } from "@openuidev/lang-core";
import { MAX_ALL_PARTS, MAX_PARTS, MAX_SOURCE, PARTS, type Part, type PartName } from "./schema";

const ROOT = "Board";
const parser = createParser(
  {
    $defs: Object.fromEntries(
      [
        [ROOT, ["parts"]] as const,
        ...Object.entries(PARTS).map(([name, { args }]) => [name, Object.keys(args.shape)] as const),
      ].map(([name, args]) => [name, { properties: Object.fromEntries(args.map((a) => [a, {}])), required: [] }]),
    ),
  },
  ROOT,
);

const STRING = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/y;
const COMMENT = /(?:\/\/|#)[^\n]*/y;
const at = (pattern: RegExp, source: string, i: number) => {
  pattern.lastIndex = i;
  return pattern.exec(source)?.[0];
};

const NUMBER = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const WORD = /[A-Za-z_]\w*/y;
const LITERALS = new Set(["null", "true", "false"]);

/**
 * Whether the block holds nothing but whole `name = Part(…)` statements of literals, parts written in place and other
 * statements' names, each name given once and named at most once. The parser skips what it can't read (a sentence
 * among the statements, say), which would silently lose what the agent wrote, and it copies what a name stands for
 * wherever it's named, so a name used twice over and over would grow without end.
 */
function onlyStatements(source: string): boolean {
  const names = new Set<string>();
  const named = new Set<string>();
  const blank = () => {
    for (;;) {
      const skip = at(/\s+/y, source, i) ?? at(COMMENT, source, i);
      if (!skip) return;
      i += skip.length;
    }
  };
  let i = 0;
  for (blank(); i < source.length; blank()) {
    const head = /([A-Za-z_]\w*)[ \t]*=\s*[A-Z]\w*\s*(?=\()/y;
    head.lastIndex = i;
    const [all, name = ""] = head.exec(source) ?? [];
    if (!all || names.has(name)) return false;
    names.add(name);
    i += all.length;
    let depth = 0;
    do {
      const literal = at(STRING, source, i) ?? at(NUMBER, source, i) ?? at(/\s+/y, source, i);
      const word = literal ? undefined : at(WORD, source, i);
      if (literal) i += literal.length;
      else if (word) {
        i += word.length;
        // A part written in place: its brackets are counted like the rest.
        if (LITERALS.has(word) || (/^[A-Z]/.test(word) && at(/\s*(?=\()/y, source, i) !== undefined)) continue;
        if (word === "root" || named.has(word)) return false;
        named.add(word);
      } else {
        const c = source[i++];
        if (c === "(" || c === "[") depth++;
        else if (c === ")" || c === "]") depth--;
        else if (c !== ",") return false;
      }
    } while (depth > 0);
    if (!at(/[ \t]*(?:(?:\/\/|#)[^\n]*)?(?:\r?\n|$)/y, source, i) && i < source.length) return false;
  }
  return true;
}

function partOf(node: unknown, inCard = false): Part | undefined {
  if (!isElementNode(node)) return undefined;
  const { typeName, props } = node as ElementNode;
  if (!Object.hasOwn(PARTS, typeName)) return undefined;
  let given: Record<string, unknown> = props;
  if (typeName === "Card") {
    if (inCard || !Array.isArray(props.parts)) return undefined;
    const held = props.parts.map((p) => partOf(p, true));
    if (!held.every((p) => p !== undefined)) return undefined;
    given = { ...props, parts: held };
  }
  const read = PARTS[typeName as PartName].args.safeParse(given);
  return read.success ? ({ part: typeName, ...read.data } as Part) : undefined;
}

/** A block's parts, or nothing if any of it can't be shown as written: it then stays readable code. */
export function readParts(source: string): Part[] | undefined {
  if (source.length > MAX_SOURCE) return undefined;
  try {
    if (!onlyStatements(source)) return undefined;
    const { root, meta } = parser.parse(source);
    if (meta.incomplete || meta.errors.length || meta.unresolved.length || meta.orphaned.length) return undefined;
    const children = root?.typeName === ROOT ? root.props.parts : undefined;
    if (!Array.isArray(children) || !children.length || children.length > MAX_PARTS) return undefined;
    const parts = children.map((child) => partOf(child));
    if (!parts.every((p) => p !== undefined)) return undefined;
    const all = parts.reduce((n, p) => n + (p.part === "Card" ? 1 + p.parts.length : 1), 0);
    return all <= MAX_ALL_PARTS ? parts : undefined;
  } catch {
    return undefined;
  }
}
