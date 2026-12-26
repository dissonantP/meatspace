import parse from "style-to-object";

/**
 * What an agent's inline CSS may do (see docs/SECURITY.md): any look, as long as it loads nothing, stays in its own
 * message and can be read in every color scheme. Whatever isn't on these lists is left out.
 */

const PROPERTIES = new Set(
  `font-family font-size font-weight font-style font-variant font-variant-caps font-variant-numeric font-stretch
  letter-spacing word-spacing line-height text-align text-indent text-transform text-decoration text-decoration-line
  text-decoration-style text-decoration-color text-decoration-thickness text-shadow text-wrap white-space
  vertical-align overflow-wrap word-break hyphens opacity
  padding padding-top padding-right padding-bottom padding-left padding-inline padding-block
  margin margin-top margin-right margin-bottom margin-left margin-inline margin-block
  border border-top border-right border-bottom border-left border-width border-style border-color
  border-top-width border-right-width border-bottom-width border-left-width
  border-top-style border-right-style border-bottom-style border-left-style
  border-top-color border-right-color border-bottom-color border-left-color
  border-inline border-inline-start border-inline-end outline
  border-radius border-top-left-radius border-top-right-radius border-bottom-left-radius border-bottom-right-radius
  border-collapse border-spacing table-layout box-shadow box-decoration-break -webkit-box-decoration-break box-sizing
  display width min-width max-width height min-height aspect-ratio float clear overflow overflow-x
  flex flex-direction flex-wrap flex-flow flex-grow flex-shrink flex-basis order gap row-gap column-gap
  align-items align-content align-self justify-content justify-items justify-self place-items place-content place-self
  grid-template-columns grid-template-rows grid-template-areas grid-area grid-column grid-row
  grid-auto-flow grid-auto-columns grid-auto-rows columns column-count column-width column-rule
  list-style list-style-type list-style-position`.split(/\s+/),
);

/** Colors, gradients and sizes only, so no value can fetch anything. */
const FUNCTIONS = new Set(
  `rgb rgba hsl hsla hwb lab lch oklab oklch color-mix linear-gradient radial-gradient conic-gradient
  repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient min max clamp minmax repeat fit-content
  var`.split(/\s+/),
);

/** The scheme's colors, by the names an agent may use. */
const GROUND_VARS = ["bg", "panel", "raised", "sunk"];
const COLOR_VARS = [
  ...["fg", "muted", "link", "accent", "ok", "danger", "border", "border-strong"],
  ...["red", "amber", "green", "cyan", "blue", "violet", "pink", "slate"].map((c) => `sc-${c}`),
];
const VARS = [...GROUND_VARS, ...COLOR_VARS];
const VAR = new RegExp(`var\\(\\s*--(?:${VARS.join("|")})\\s*\\)`, "g");
const GROUND = new RegExp(`^var\\(\\s*--(?:${GROUND_VARS.join("|")})\\s*\\)$`);

const DISPLAY =
  /^(block|inline|inline-block|flow-root|flex|inline-flex|grid|inline-grid|list-item|(inline-)?table(-[a-z-]+)?)$/;
const COUNTED = /^(grid|column|flex|order|aspect)/;
const MAX_LENGTH = 400;
/** The most of each unit; a plain number can be a weight or a color's. */
const MOST: Record<string, number> = {
  px: 1000,
  pt: 750,
  em: 40,
  rem: 40,
  ch: 200,
  ex: 80,
  lh: 20,
  fr: 100,
  "%": 400,
  deg: 3600,
  turn: 10,
  "": 1000,
};
/** The most of each unit a text's shadow may reach. */
const SHADOW: Record<string, number> = { px: 24, pt: 18, em: 1.5, rem: 1.5, "": 0 };
/** The furthest below zero a property may go. */
const LEAST: Record<string, Record<string, number>> = {
  "letter-spacing": { px: 2, pt: 1.5, em: 0.1, rem: 0.1 },
  "text-shadow": SHADOW,
  "box-shadow": MOST,
  "grid-area": { "": 24 },
  "grid-column": { "": 24 },
  "grid-row": { "": 24 },
};
const NUMBER = /([-+]?)(\d*\.?\d+)([a-z%]*)/g;
const COLOR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\([^()]*\)/gi;
/** The one sum allowed: its two parts are each within bounds, so it is too. */
const SUM = /^calc\(\s*(\d*\.?\d+)(%|px|pt|em|rem|ch)\s+[-+]\s+(\d*\.?\d+)(%|px|pt|em|rem|ch)\s*\)$/;
const SUMMED = new Set(["width", "min-width", "max-width", "flex-basis"]);

/** The parts of `value` between commas or spaces that aren't in brackets or quotes; undefined if those don't pair up. */
function split(value: string, by: "," | " "): string[] | undefined {
  const parts = [""];
  let depth = 0;
  let quote = "";
  for (const c of value) {
    if (quote) {
      if (c === quote) quote = "";
      else if (/[\n\r\f]/.test(c)) return undefined;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth < 0) return undefined;
    else if (!depth && (by === "," ? c === "," : /\s/.test(c))) {
      parts.push("");
      continue;
    }
    parts[parts.length - 1] += c;
  }
  return depth || quote ? undefined : parts.map((p) => p.trim()).filter(Boolean);
}

/** Whether `value` is made only of what's allowed, with no number past its limit. */
function isSafe(property: string, value: string) {
  if (value.length > MAX_LENGTH || /[\\@;{}<>!]|\/\*/.test(value) || !split(value, ",")) return false;
  const plain = value.replace(/"[^"]*"|'[^']*'/g, " ");
  const [, a, unitA = "", b, unitB = ""] = (SUMMED.has(property) && SUM.exec(plain.toLowerCase())) || [];
  if (a && b) return Number(a) <= (MOST[unitA] ?? 0) && Number(b) <= (MOST[unitB] ?? 0);
  // No sums or products: inside `max()` and the like they'd get past the limits.
  if (/\*|[-+]\s/.test(plain) || (/\b(?:min|max|clamp)\(/i.test(plain) && plain.includes("/"))) return false;
  for (const [, name = ""] of plain.matchAll(/([\w-]*)\(/g)) if (!FUNCTIONS.has(name)) return false;
  const rest = plain.replace(VAR, " ").toLowerCase();
  if (/var\(|--/.test(rest)) return false;
  const gradient = property === "background" && rest.includes("gradient(");
  for (const [, sign, digits, unit = ""] of rest
    .replace(COLOR_FUNCTION, " ")
    .replace(/#[0-9a-f]+\b/g, " ")
    .matchAll(NUMBER)) {
    const most = property === "text-shadow" ? SHADOW[unit] : !unit && COUNTED.test(property) ? 24 : MOST[unit];
    if (most === undefined || Number(digits) > most) return false;
    if (sign === "-" && !gradient && Number(digits) > (LEAST[property]?.[unit] ?? 0)) return false;
  }
  return true;
}

/** What text sits on: the scheme's own background, or one the message painted, in a color of the scheme or its own. */
export type Ground = "page" | "scheme" | "own";

const HEX = "#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\\b";
const COLOR_CALL = "\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix|var)\\((?:[^()]|\\([^()]*\\))*\\)";
const COLOR = new RegExp(`${HEX}|${COLOR_CALL}|\\b[a-z]{3,}\\b(?![(-])`, "gi");
const ONE_COLOR = new RegExp(`^(?:${HEX}|${COLOR_CALL}|[a-z]+)$`, "i");
/** `currentcolor` is another color in each place it's used, so what's readable on it can't be told. */
const isColor = (v: string) => ONE_COLOR.test(v) && !/currentcolor/i.test(v);
const NOT_A_COLOR =
  /^(to|top|right|bottom|left|center|at|in|from|circle|ellipse|closest|farthest|side|corner|shorter|longer|increasing|decreasing|hue|deg|turn|srgb|linear|oklab|oklch|lab|lch|hsl|hwb|xyz|none|inherit|initial|unset|revert|transparent|currentcolor)$/i;

/** How solid a color is, from 0 to 1. */
function alphaOf(color: string): number {
  if (/^transparent$/i.test(color)) return 0;
  if (color.startsWith("#")) {
    const hex = color.length === 5 ? color.slice(4).repeat(2) : color.length === 9 ? color.slice(7) : "ff";
    return Number.parseInt(hex, 16) / 255;
  }
  if (/^color-mix\(/i.test(color)) return Math.min(...(color.slice(10).match(COLOR) ?? []).map(alphaOf), 1);
  const alpha = color.startsWith("var(") ? undefined : (/\/([^)]*)\)$/.exec(color)?.[1] ?? color.split(",")[3]);
  if (alpha === undefined) return 1;
  const [, digits, percent] = /^\s*(\d*\.?\d+)(%?)\s*\)?$/.exec(alpha) ?? [];
  return digits ? Number(digits) / (percent ? 100 : 1) : 0;
}
/** Less solid than this, it's a tint: what's under it still decides what can be read on it. */
const SOLID = 0.85;
const solid = (color: string) =>
  /^(?:[a-z]+|#(?:.{3}|.{6}))$/i.test(color) ? color : `oklch(from ${color} l c h / 1)`;
const tint = (color: string) => `oklch(from ${color} l c h / min(alpha, 0.25))`;

/** A color for text on the page, only as light or dark as it can be read at in the reader's scheme. */
const readable = (color: string) =>
  `light-dark(oklch(from ${color} min(l, 0.5) c h / 1), oklch(from ${color} max(l, 0.74) c h / 1))`;
/** Black or white, whichever is read on `color`. */
const onColor = (color: string) => `oklch(from ${color} clamp(0, (0.65 - l) * 1000, 1) 0 h / 1)`;
/** The colors' middle, for what's read on all of a gradient. */
const meanOf = (colors: string[]) =>
  colors
    .slice(0, 8)
    .reduce((mean, color, i) => `color-mix(in oklab, ${mean} ${Math.round((100 * i) / (i + 1))}%, ${color})`);

/** `back`: the background as one flat color, for what must be read on it whatever's drawn around it. */
type Painted = { css: string[]; ground: Ground; back: string; auto?: string; tint?: boolean };

/** `color` as see-through as `alpha`, over `back`. */
const over = (color: string, alpha: number, back: string) =>
  `color-mix(in srgb, ${solid(color)} ${Math.round(100 * alpha)}%, ${back})`;

function gradient(value: string, { under, back }: Place): Painted | undefined {
  const layers = split(value, ",") ?? [];
  // Whole layers only: with a size or place of its own, one leaves text on what's under it.
  if (!layers.every((l) => /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/.test(l) && split(l, " ")?.length === 1))
    return undefined;
  const stops = (value.match(COLOR) ?? []).filter((c) => !NOT_A_COLOR.test(c) || /^transparent$/i.test(c));
  if (!stops.length || !stops.every((c) => isColor(c))) return undefined;
  const css = `background-image: ${value}`;
  const grounds = stops.filter((c) => GROUND.test(c));
  if (grounds.length === stops.length)
    return { css: [css, "color: var(--fg)"], ground: "page", back: grounds[0] as string };
  if (!grounds.length && stops.every((c) => alphaOf(c) >= SOLID))
    return {
      css: [css],
      ground: stops.some((c) => c.includes("var(")) ? "scheme" : "own",
      back: meanOf(stops),
      auto: onColor(meanOf(stops)),
    };
  // Several tints on top of each other would add up to a solid color.
  if (layers.length > 1 || (grounds.length && under !== "page")) return undefined;
  const tinted = value.replace(COLOR, (c) => (NOT_A_COLOR.test(c) || GROUND.test(c) ? c : tint(c)));
  const colors = stops.filter((c) => !NOT_A_COLOR.test(c) && !GROUND.test(c)).map(solid);
  if (!colors.length) return undefined;
  return { css: [`background-image: ${tinted}`], ground: under, back: over(meanOf(colors), 0.12, back), tint: true };
}

function background(value: string, place: Place): Painted | undefined {
  const { under, back } = place;
  if (!isColor(value)) return gradient(value, place);
  if (NOT_A_COLOR.test(value)) return undefined;
  if (GROUND.test(value))
    return { css: [`background-color: ${value}`, "color: var(--fg)"], ground: "page", back: value };
  if (alphaOf(value) < SOLID)
    return {
      css: [`background-color: ${tint(value)}`],
      ground: under,
      back: over(value, Math.min(alphaOf(value), 0.25), back),
      tint: true,
    };
  return {
    css: [`background-color: ${value.startsWith("var(") ? value : solid(value)}`],
    ground: value.includes("var(") ? "scheme" : "own",
    back: solid(value),
    auto: onColor(value),
  };
}

const FONT =
  /^((?:(?:normal|italic|oblique|small-caps|bold|bolder|lighter|[1-9]00)\s+)*)([\d.]+[a-z%]+|medium|(?:x{1,3}-)?(?:small|large))(?:\s*\/\s*([\w.%]+))?\s+(\S.*)$/i;

/** The `font` shorthand as the properties it stands for, so each is checked as its own. */
function fontParts(value: string): [string, string][] {
  const [, words = "", size, height, family] = (value.length <= MAX_LENGTH && FONT.exec(value)) || [];
  if (!size || !family) return [];
  const parts: [string, string][] = words
    .trim()
    .split(/\s+/)
    .filter((w) => w && !/^normal$/i.test(w))
    .map((w) => [
      /^(?:italic|oblique)$/i.test(w) ? "font-style" : /^small-caps$/i.test(w) ? "font-variant" : "font-weight",
      w,
    ]);
  return [
    ...parts,
    ["font-size", size],
    ...(height ? [["line-height", height] as [string, string]] : []),
    ["font-family", family],
  ];
}

/** The least and most a line's height may be, so lines neither run into each other nor off the message. */
const LINE_HEIGHTS: Record<string, [number, number]> = { "": [0.8, 4], em: [0.8, 4], "%": [80, 400], px: [10, 200] };
function isLineHeight(value: string) {
  const [, digits, unit = ""] = /^(\d*\.?\d+)([a-z%]*)$/i.exec(value) ?? [];
  const { [unit.toLowerCase()]: [least, most] = [1, 0] } = LINE_HEIGHTS;
  return value === "normal" || (!!digits && Number(digits) >= least && Number(digits) <= most);
}

/** Where a style is. */
export type Place = {
  /** The background around the element. */
  under: Ground;
  /** That background as one flat color. */
  back: string;
  /** How many tints it has on it. */
  tints?: number;
  /** The one the element has by itself, if it does (a highlight, a code block). */
  own?: Ground;
  /** Something around it is see-through already; more of that would add up. */
  faded?: boolean;
  /** There's nothing in it to read, as in the bar of a chart. */
  empty?: boolean;
  /** There's a link in it, which nothing may be drawn over. */
  linked?: boolean;
};
/** More would add up to a solid color. */
const MAX_TINTS = 2;

/** The style an agent wrote as it's applied, and what it changes about the place for what's inside. */
export function filterStyle(
  style: string,
  place: Place,
): { style: string; ground: Ground; back?: string; tints: number; faded: boolean } {
  const { under, own = under, empty, linked, tints = 0 } = place;
  let faded = !!place.faded;
  const wrote = new Map<string, string>();
  const write = (property: string, value: string) => {
    wrote.delete(property);
    wrote.set(property, value);
  };
  try {
    parse(style.slice(0, 4000), (name, value) => {
      const property = name.toLowerCase();
      const clean = value.trim().replace(/\s*!important$/i, "");
      if (property === "font") for (const [p, v] of fontParts(clean)) write(p, v);
      else write(property, clean);
    });
  } catch {
    return { style: "", ground: own, tints, faded };
  }
  const css: string[] = [];
  const back = wrote.get("background") ?? wrote.get("background-color") ?? wrote.get("background-image");
  const wanted = back && isSafe("background", back) ? background(back, place) : undefined;
  const painted = wanted?.tint && tints >= MAX_TINTS ? undefined : wanted;
  const ground = painted?.ground ?? own;
  if (painted) {
    css.push(...painted.css, `--say-back: ${painted.back}`);
    if (painted.auto) css.push(`--say-link: ${painted.auto}`);
    else if (!painted.tint) css.push("--say-link: var(--link)");
    else if (place.own) {
      // The tint takes the place of its own background, so what's around it shows through.
      if (painted.css[0]?.startsWith("background-image")) css.push("background-color: transparent");
      css.push("color: inherit", "--say-link: inherit");
    }
  }
  const color = wrote.get("color");
  // On a color of the scheme's, which differs between schemes, only black or white is sure to be readable.
  if (color && isSafe("color", color) && isColor(color) && !NOT_A_COLOR.test(color) && ground !== "scheme") {
    if (ground === "page") css.push(`color: ${readable(color)}`);
    else if (!color.includes("var(")) css.push(`color: ${solid(color)}`);
    else if (painted?.auto) css.push(`color: ${painted.auto}`);
  } else if (painted?.auto) css.push(`color: ${painted.auto}`);
  for (const [property, written] of wrote) {
    if (!PROPERTIES.has(property)) continue;
    // See-through, a link can end up under what follows; a line through or under all the text hides which part is one.
    if (linked && (property === "opacity" || property.startsWith("text-decoration"))) continue;
    if (empty && wrote.has("height") && property.startsWith("overflow")) continue;
    // "9999px" is how a pill's ends are written.
    const value = property.endsWith("radius")
      ? written.replace(/\d+(?:\.\d+)?(?=px)/g, (n) => `${Math.min(Number(n), 1000)}`)
      : written;
    if (!isSafe(property, value)) continue;
    const single = split(value, ",")?.length === 1;
    if (property === "display") {
      if (DISPLAY.test(value)) css.push(`display: ${value}`);
    } else if (property === "font-size") {
      // Never by a step from what it's in ("larger"), which would add up.
      if (/^[\d.]|\(/.test(value) && single)
        css.push(`font-size: clamp(calc(0.7 * var(--u)), ${value}, calc(6 * var(--u)))`);
      else if (/^(?:medium|(?:x{1,3}-)?(?:small|large))$/.test(value)) css.push(`font-size: ${value}`);
    } else if (property === "aspect-ratio") {
      const [, w, h = "1"] = /^(\d*\.?\d+)(?:\s*\/\s*(\d*\.?\d+))?$/.exec(value) ?? [];
      if (Number(h) && Number(w) / Number(h) >= 0.25) css.push(`aspect-ratio: ${value}`);
    } else if (property === "line-height") {
      if (isLineHeight(value)) css.push(`line-height: ${value}`);
    } else if (property === "opacity") {
      const [, digits, percent] = /^(\d*\.?\d+)(%?)$/.exec(value) ?? [];
      const alpha = Math.max(0.6, Number(digits) / (percent ? 100 : 1));
      if (faded || !(alpha < 1)) continue;
      css.push(`opacity: ${alpha}`);
      faded = true;
    } else if (property === "max-width" || property === "min-width") {
      if (single) css.push(`${property}: min(${value === "0" ? "0px" : value}, 100%)`);
    }
    // Around text at least that high, so what's in it never spills over what follows.
    else if (property === "height") css.push(empty ? `height: ${value}; overflow: hidden` : `min-height: ${value}`);
    else css.push(`${property}: ${value}`);
  }
  return {
    style: css.join("; "),
    ground,
    back: painted?.back,
    tints: painted ? (painted.tint ? tints + 1 : 0) : tints,
    faded,
  };
}
