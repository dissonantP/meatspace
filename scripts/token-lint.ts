// Fails when the new App (web/src/ui and its other folders, APP_DIRS) uses a raw color or a length with a unit anywhere but its tokens
// stylesheet: in CSS declarations, and in inline `style={{...}}` objects in TS/TSX. Media and container
// queries are left alone, since they can't use custom properties. Style objects built elsewhere
// aren't seen. Run: node scripts/token-lint.ts [dir...]
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Finding = { line: number; problem: string };

const TOKENS = "tokens.css";
const UI = "web/src/ui";
/** The new App's folders; the tokens live in the first. */
const APP_DIRS = [
  UI,
  "web/src/shell",
  "web/src/navigator",
  "web/src/spaces",
  "web/src/space",
  "web/src/folders",
  "web/src/chat",
  "web/src/files",
  "web/src/tasks",
  "web/src/tracker",
  "web/src/flows",
  "web/src/conversation",
];

// CSS named colors (CSS Color 4), apart from transparent and currentColor, which aren't design values.
const NAMED_COLORS = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood
  cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray
  darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen
  darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue
  firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew
  hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
  lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray
  lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue
  mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred
  midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid
  palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple
  rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue
  slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white
  whitesmoke yellow yellowgreen`.split(/\s+/),
);

const HEX = /#[0-9a-f]{3,8}\b/gi;
const COLOR_FN = /(?<![-\w])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;
const WORD = /(?<![-\w#.])[a-z]+(?![-\w(])/gi;
const LENGTH =
  /(?<![\w.#]|[\w-]-)-?\d*\.?\d+(?:px|r?em|ex|ch|cap|ic|r?lh|[sdl]?v(?:[hwib]|min|max)|cq(?:[hwib]|min|max)|cm|mm|q|in|pt|pc)(?![-\w])/gi;

const LENGTH_KEY =
  /(width|height|top|left|right|bottom|margin\w*|padding\w*|gap|inset\w*|fontSize|radius|indent|spacing|basis)$/i;

const lineAt = (text: string, offset: number) => text.slice(0, offset).split("\n").length;

// Blanks out comments, strings and url() contents, keeping offsets (and so line numbers) intact.
const blank = (s: string) => s.replace(/[^\n]/g, " ");
const stripCss = (css: string) =>
  css
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/"[^"\n]*"|'[^'\n]*'/g, blank)
    .replace(/url\([^)]*\)/gi, blank);

// Raw colors and lengths in one value; `at` is the value's offset in `text`.
function checkValue(text: string, value: string, at: number): Finding[] {
  const found: Finding[] = [];
  const add = (re: RegExp, kind: string, keep = (_: string) => true) => {
    for (const m of value.matchAll(re))
      if (keep(m[0])) found.push({ line: lineAt(text, at + m.index), problem: `raw ${kind} ${m[0].trim()}` });
  };
  add(HEX, "color");
  add(COLOR_FN, "color");
  add(WORD, "color", (w) => NAMED_COLORS.has(w.toLowerCase()));
  add(LENGTH, "size");
  return found;
}

export function lintCss(css: string): Finding[] {
  const text = stripCss(css);
  // A declaration ends at ; or }. Selectors (a:hover {) and query conditions ((width: 700px) {) don't.
  const decl = /[-\w]+\s*:([^;{}]*)(?=[;}])/g;
  return [...text.matchAll(decl)].flatMap((m) => checkValue(text, m[1], m.index + m[0].length - m[1].length));
}

// The source of each `style={{ ... }}` object, with its offset.
function styleObjects(src: string) {
  const objects: { body: string; at: number }[] = [];
  for (const m of src.matchAll(/style=\{\{/g)) {
    const start = m.index + m[0].length - 1;
    let depth = 0;
    for (let i = start; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}" && --depth === 0) {
        objects.push({ body: src.slice(start, i + 1), at: start });
        break;
      }
    }
  }
  return objects;
}

export function lintInlineStyles(src: string): Finding[] {
  // Strings are matched first so a // inside one isn't taken for a comment.
  const text = src.replace(/("[^"\n]*"|'[^'\n]*'|`[^`]*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m, str) => str ?? blank(m));
  return styleObjects(text).flatMap(({ body, at }) => {
    const found: Finding[] = [];
    // String and template literal contents are CSS values.
    for (const m of body.matchAll(/"[^"\n]*"|'[^'\n]*'|`[^`]*`/g)) found.push(...checkValue(text, m[0], at + m.index));
    // React adds px to a bare number on a length property.
    for (const m of body.matchAll(/(\w+)\s*:\s*(-?\d*\.?\d+)(?=\s*[,}])/g))
      if (LENGTH_KEY.test(m[1]) && m[1] !== "lineHeight" && Number(m[2]) !== 0)
        found.push({ line: lineAt(text, at + m.index), problem: `raw size ${m[2]} (React adds px)` });
    return found;
  });
}

export function lintDir(dir: string, tokens = join(dir, TOKENS)): string[] {
  const files = globSync("**/*.{css,ts,tsx}", { cwd: dir }).filter((f) => f !== TOKENS);
  return files.sort().flatMap((file) => {
    const src = readFileSync(join(dir, file), "utf8");
    const findings = file.endsWith(".css") ? lintCss(src) : lintInlineStyles(src);
    return findings.map((f) => `${join(dir, file)}:${f.line}: ${f.problem}; use a token from ${tokens}`);
  });
}

if (import.meta.main) {
  const dirs = process.argv.length > 2 ? process.argv.slice(2) : APP_DIRS;
  const errors = dirs.flatMap((d) => lintDir(d, join(UI, TOKENS)));
  for (const e of errors) console.error(e);
  if (errors.length) process.exit(1);
}
