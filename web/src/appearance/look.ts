import { useSyncExternalStore } from "react";
import { CODE_FONTS, type CodeFont, STYLES, type Style, TEXT_FONTS, type TextFont } from "./fonts";
import {
  COLOR_TOKENS,
  type Colors,
  type ColorToken,
  DEFAULT_SCHEME,
  HEX_COLOR,
  isLight,
  isPreset,
  PRESETS,
  type Scheme,
} from "./schemes";

/**
 * The App's look, kept per device like the text size: its fonts, its color scheme, and the custom
 * schemes made here. It's applied as one stylesheet over the tokens, so changing it restyles the App
 * at once, dialogs and menus included.
 */
export type Look = {
  font: TextFont;
  mono: CodeFont;
  style: Style;
  /** A preset's id or a custom scheme's. */
  scheme: string;
  custom: Record<string, Scheme>;
};

const KEY = "meatspace.look";
export const DEFAULT_LOOK: Look = {
  font: "archivo",
  mono: "jetbrains",
  style: "regular",
  scheme: DEFAULT_SCHEME,
  custom: {},
};

/** The saved look, with anything it no longer knows replaced by the default. */
export function readLook(saved: string | null): Look {
  try {
    const v = { ...DEFAULT_LOOK, ...JSON.parse(saved ?? "{}") } as Look;
    return {
      font: Object.hasOwn(TEXT_FONTS, v.font) ? v.font : DEFAULT_LOOK.font,
      mono: Object.hasOwn(CODE_FONTS, v.mono) ? v.mono : DEFAULT_LOOK.mono,
      style: Object.hasOwn(STYLES, v.style) ? v.style : DEFAULT_LOOK.style,
      scheme: isPreset(v.scheme) || Object.hasOwn(v.custom, v.scheme) ? v.scheme : DEFAULT_SCHEME,
      custom: Object.fromEntries(Object.entries(v.custom).map(([id, s]) => [id, savedScheme(s)])),
    };
  } catch {
    return DEFAULT_LOOK;
  }
}

/**
 * A saved custom scheme as the stylesheet can take it: each token's color if it's a hex color, else (a
 * token added since, or anything else) the default scheme's.
 */
function savedScheme(s: Scheme): Scheme {
  const fallback = PRESETS[DEFAULT_SCHEME].colors;
  // A light scheme saved before there was a sheet gets Paper's, which shows on a light page.
  const bg = s.colors?.bg;
  const sheet = typeof bg === "string" && HEX_COLOR.test(bg) && isLight(s.colors) ? PRESETS.paper.colors : fallback;
  const color = (t: ColorToken) => {
    const c = s.colors?.[t];
    if (typeof c === "string" && HEX_COLOR.test(c)) return c;
    return t === "sheet" || t === "sheet-line" ? sheet[t] : fallback[t];
  };
  return { name: String(s.name), colors: Object.fromEntries(COLOR_TOKENS.map((t) => [t, color(t)])) as Colors };
}

/** The scheme `id` names in `look`. */
export function schemeOf(look: Look, id = look.scheme): Scheme {
  return isPreset(id) ? PRESETS[id] : (look.custom[id] ?? PRESETS[DEFAULT_SCHEME]);
}

/** The stylesheet that gives the App `look`: the scheme's tokens and the fonts. */
export function lookCss(look: Look): string {
  const { colors } = schemeOf(look);
  const vars = [
    ...COLOR_TOKENS.map((t) => `--${t}: ${colors[t]};`),
    `--font: ${TEXT_FONTS[look.font].stack};`,
    `--mono: ${CODE_FONTS[look.mono].stack};`,
    `--fw: ${STYLES[look.style].weight};`,
    `color-scheme: ${isLight(colors) ? "light" : "dark"};`,
  ];
  return `.ms { ${vars.join(" ")} } ${sheetCss(colors.sheet)} ${paperCss()}`;
}

/** The tokens a reply's content uses, as named in Swiss and Paper, that change on the sheet. */
const INK: ColorToken[] = ["fg", "muted", "border", "border-strong", "hair"];
const HUES: ColorToken[] = [
  "ok",
  "danger",
  "sc-red",
  "sc-amber",
  "sc-green",
  "sc-cyan",
  "sc-blue",
  "sc-violet",
  "sc-pink",
  "sc-slate",
];

/**
 * The color tokens on the sheet a turn's final answer is on (chat.css), so what an agent styled with them reads
 * there: Paper's on a light sheet, Swiss's on a dark one, over backgrounds taken from the sheet itself. A code
 * block on the sheet is the other way round, with the other's.
 */
function sheetCss(sheet: string): string {
  const light = isLight({ ...PRESETS.swiss.colors, bg: sheet });
  const tint = "color-mix(in srgb, var(--fg) 7%, var(--sheet))";
  const backs = ["--bg: var(--sheet);", ...["panel", "raised", "sunk"].map((t) => `--${t}: ${tint};`)];
  const code = PRESETS[light ? "swiss" : "paper"].colors;
  const block = (["bg", "panel", "raised", "sunk"] as const).map((t) => `--${t}: ${code[t]};`);
  return (
    `.ms .ms-sheet { ${inkCss(light, backs)} } ` +
    `.ms .ms-sheet :is(.ms-md-code, pre) { ${inkCss(!light, block)} color: var(--fg); }`
  );
}

/**
 * The same for the reply themes that put the answer on paper of their own (replies/themes.css): ink for a light ground,
 * whatever the scheme. A reply with parts has no paper, and keeps the scheme's.
 */
function paperCss(): string {
  const on = ["zine", "candy"]
    .map((t) => `[data-reply-theme="${t}"] .ms .ms-chat-turn > .ms-chat-answer:not(.ms-has-parts)`)
    .join(", ");
  const backs = ["--bg: var(--reply-back);", ...["panel", "raised", "sunk"].map((t) => `--${t}: #1b1a1714;`)];
  const code = (["bg", "panel", "raised", "sunk"] as const).map((t) => `--${t}: ${PRESETS.swiss.colors[t]};`);
  return (
    `:is(${on}) { ${inkCss(true, backs)} } ` +
    `:is(${on}) :is(.ms-md-code, pre) { ${inkCss(false, code)} color: var(--fg); }`
  );
}

/** Text, lines and hues for a light or a dark background, over `backs`. */
function inkCss(light: boolean, backs: string[]): string {
  const on = PRESETS[light ? "paper" : "swiss"].colors;
  return [
    `color-scheme: ${light ? "light" : "dark"};`,
    ...INK.map((t) => `--${t}: ${on[t]};`),
    // A little deeper than on Paper's page, as the sheet is darker than that.
    ...HUES.map((t) => `--${t}: ${light ? `color-mix(in srgb, ${on[t]} 80%, black)` : on[t]};`),
    ...backs,
    ...["link", "accent", "hl"].map((t) => `--${t}: var(--fg);`),
    ...["accent-fg", "hl-fg"].map((t) => `--${t}: var(--bg);`),
  ].join(" ");
}

let current = DEFAULT_LOOK;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function apply(look: Look) {
  current = look;
  let sheet = document.getElementById("ms-look");
  if (!sheet) {
    sheet = document.createElement("style");
    sheet.id = "ms-look";
    document.head.append(sheet);
  }
  sheet.textContent = lookCss(look);
  for (const l of listeners) l();
}

/** Applies the saved look; main.tsx calls it before the App renders. */
export function applySavedLook() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {}
  apply(readLook(saved));
}

/** Changes the look, applies it and keeps it. */
export function setLook(change: Partial<Look>) {
  apply({ ...current, ...change });
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {}
}

/** The look as it changes. */
export function useLook(): Look {
  return useSyncExternalStore(subscribe, () => current);
}

/** Makes a custom scheme as a copy of `from` (the current one by default), and picks it. Returns its id. */
export function copyScheme(from = current.scheme): string {
  const base = schemeOf(current, from);
  const id = `custom-${crypto.randomUUID()}`;
  setLook({
    scheme: id,
    custom: { ...current.custom, [id]: { name: `${base.name} copy`, colors: { ...base.colors } } },
  });
  return id;
}

/** Changes a custom scheme. */
export function updateScheme(id: string, scheme: Scheme) {
  setLook({ custom: { ...current.custom, [id]: scheme } });
}

/** Deletes a custom scheme; if it was in use, the default takes its place. */
export function deleteScheme(id: string) {
  const { [id]: _, ...custom } = current.custom;
  setLook({ custom, scheme: current.scheme === id ? DEFAULT_SCHEME : current.scheme });
}
