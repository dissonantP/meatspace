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
  const color = (t: ColorToken) => {
    const c = s.colors?.[t];
    return typeof c === "string" && HEX_COLOR.test(c) ? c : fallback[t];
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
  return `.ms { ${vars.join(" ")} }`;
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
