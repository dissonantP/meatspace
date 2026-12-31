import { COLOR_TOKENS, type Colors, type ColorToken, contrast, HEX_COLOR, TOKEN_GROUPS } from "@meatspace/shared";

export { COLOR_TOKENS, type Colors, type ColorToken, HEX_COLOR, TOKEN_GROUPS };

/**
 * Color schemes: the preset ones, over the tokens `@meatspace/shared` lists. Swiss is the tokens' own values.
 */
export type Scheme = { name: string; colors: Colors };

export const PRESETS = {
  swiss: {
    name: "Swiss",
    colors: {
      bg: "#0a0a0a",
      panel: "#121211",
      raised: "#171715",
      sunk: "#070707",
      sheet: "#dedbd0",
      "sheet-line": "#dedbd0",
      overlay: "#000000aa",
      shadow: "#000000cc",
      fg: "#f2f0e8",
      muted: "#8d8b82",
      hl: "#c9c7bd",
      "hl-fg": "#0a0a0a",
      "accent-fg": "#0a0a0a",
      "danger-fg": "#0a0a0a",
      link: "#f2f0e8",
      border: "#34342f",
      "border-strong": "#4a4a45",
      hair: "#1c1c1a",
      tree: "#55544e",
      accent: "#c9c7bd",
      "accent-wash": "#c9c7bd14",
      "st-working": "#e8743b",
      "st-idle": "#8d8b82",
      "st-blocked": "#ff5a3c",
      "st-new": "#8db3a0",
      ok: "#86b574",
      danger: "#ff5a3c",
      "danger-wash": "#ff5a3c0f",
      "danger-line": "#ff5a3c73",
      "sc-red": "#e5645c",
      "sc-amber": "#e0b040",
      "sc-green": "#6cc47e",
      "sc-cyan": "#4fb8d8",
      "sc-blue": "#6a9cf0",
      "sc-violet": "#a888e8",
      "sc-pink": "#e87fb0",
      "sc-slate": "#8a95a5",
    },
  },
  ember: {
    name: "Ember",
    colors: {
      bg: "#0d0e10",
      panel: "#15171a",
      raised: "#1d2024",
      sunk: "#0a0b0c",
      sheet: "#e2ded8",
      "sheet-line": "#e2ded8",
      overlay: "#00000099",
      shadow: "#00000080",
      fg: "#e8e8e8",
      muted: "#ababab",
      hl: "#c8c8c8",
      "hl-fg": "#0d0e10",
      "accent-fg": "#0d0e10",
      "danger-fg": "#0d0e10",
      link: "#f0a070",
      border: "#2b2f35",
      "border-strong": "#454a52",
      hair: "#202328",
      tree: "#3a3f46",
      accent: "#f0803c",
      "accent-wash": "#f0803c14",
      "st-working": "#2fe0cb",
      "st-idle": "#ababab",
      "st-blocked": "#ff5f56",
      "st-new": "#6aa8ff",
      ok: "#7bd88f",
      danger: "#ff5f56",
      "danger-wash": "#ff5f560f",
      "danger-line": "#ff5f5673",
      "sc-red": "#e5645c",
      "sc-amber": "#e0b040",
      "sc-green": "#6cc47e",
      "sc-cyan": "#4fb8d8",
      "sc-blue": "#6a9cf0",
      "sc-violet": "#a888e8",
      "sc-pink": "#e87fb0",
      "sc-slate": "#8a95a5",
    },
  },
  graphite: {
    name: "Graphite",
    colors: {
      bg: "#0f1115",
      panel: "#161a20",
      raised: "#1e232b",
      sunk: "#0b0d10",
      sheet: "#dadee6",
      "sheet-line": "#dadee6",
      overlay: "#00000099",
      shadow: "#00000080",
      fg: "#e3e7ee",
      muted: "#a2abb8",
      hl: "#c4cad3",
      "hl-fg": "#0f1115",
      "accent-fg": "#0f1115",
      "danger-fg": "#0f1115",
      link: "#8cc0ff",
      border: "#2a313b",
      "border-strong": "#434c58",
      hair: "#1f252d",
      tree: "#38414c",
      accent: "#5aa2ff",
      "accent-wash": "#5aa2ff14",
      "st-working": "#2fe0cb",
      "st-idle": "#a2abb8",
      "st-blocked": "#ff6b62",
      "st-new": "#c792ea",
      ok: "#7bd88f",
      danger: "#ff6b62",
      "danger-wash": "#ff6b620f",
      "danger-line": "#ff6b6273",
      "sc-red": "#e5645c",
      "sc-amber": "#e0b040",
      "sc-green": "#6cc47e",
      "sc-cyan": "#4fb8d8",
      "sc-blue": "#6a9cf0",
      "sc-violet": "#a888e8",
      "sc-pink": "#e87fb0",
      "sc-slate": "#8a95a5",
    },
  },
  moss: {
    name: "Moss",
    colors: {
      bg: "#0e100e",
      panel: "#151915",
      raised: "#1c221c",
      sunk: "#0a0c0a",
      sheet: "#dbe0d5",
      "sheet-line": "#dbe0d5",
      overlay: "#00000099",
      shadow: "#00000080",
      fg: "#e4e8e1",
      muted: "#a7ada2",
      hl: "#c5cbc0",
      "hl-fg": "#0e100e",
      "accent-fg": "#0e100e",
      "danger-fg": "#0e100e",
      link: "#b4dc8a",
      border: "#2a3029",
      "border-strong": "#444c42",
      hair: "#1f241f",
      tree: "#384037",
      accent: "#9ccc65",
      "accent-wash": "#9ccc6514",
      "st-working": "#e5c07b",
      "st-idle": "#a7ada2",
      "st-blocked": "#ff6b5e",
      "st-new": "#6ec3e6",
      ok: "#4fc3a1",
      danger: "#ff6b5e",
      "danger-wash": "#ff6b5e0f",
      "danger-line": "#ff6b5e73",
      "sc-red": "#e5645c",
      "sc-amber": "#e0b040",
      "sc-green": "#6cc47e",
      "sc-cyan": "#4fb8d8",
      "sc-blue": "#6a9cf0",
      "sc-violet": "#a888e8",
      "sc-pink": "#e87fb0",
      "sc-slate": "#8a95a5",
    },
  },
  paper: {
    name: "Paper",
    colors: {
      bg: "#f7f6f3",
      panel: "#efede8",
      raised: "#ffffff",
      sunk: "#e9e6df",
      sheet: "#ffffff",
      "sheet-line": "#bfbab0",
      overlay: "#1a1a1a66",
      shadow: "#00000026",
      fg: "#1c1b19",
      muted: "#64605a",
      hl: "#3a3834",
      "hl-fg": "#f7f6f3",
      "accent-fg": "#ffffff",
      "danger-fg": "#ffffff",
      link: "#9a4514",
      border: "#d9d5cc",
      "border-strong": "#a39d91",
      hair: "#e5e2db",
      tree: "#c9c4ba",
      accent: "#b4521a",
      "accent-wash": "#b4521a14",
      "st-working": "#17716a",
      "st-idle": "#64605a",
      "st-blocked": "#d23b32",
      "st-new": "#2a62c0",
      ok: "#24703f",
      danger: "#d23b32",
      "danger-wash": "#d23b320f",
      "danger-line": "#d23b3273",
      "sc-red": "#c8433b",
      "sc-amber": "#9a6a0a",
      "sc-green": "#2e8a48",
      "sc-cyan": "#1f8a9e",
      "sc-blue": "#2f62c8",
      "sc-violet": "#7048c0",
      "sc-pink": "#c0457f",
      "sc-slate": "#5a6678",
    },
  },
} as const satisfies Record<string, Scheme>;

export type PresetId = keyof typeof PRESETS;
export const DEFAULT_SCHEME: PresetId = "swiss";
export const isPreset = (id: string): id is PresetId => Object.hasOwn(PRESETS, id);

/** Whether the scheme is light, by its background, so the browser's own controls and scrollbars match. */
export function isLight(colors: Colors): boolean {
  const channel = (i: number) => Number.parseInt(colors.bg.slice(i, i + 2), 16);
  return 0.299 * channel(1) + 0.587 * channel(3) + 0.114 * channel(5) > 128;
}

/** Whether a sheet of this color takes dark text, Paper's, rather than light, Swiss's. */
export const isLightSheet = (sheet: string) => isLight({ ...PRESETS.swiss.colors, bg: sheet });

/** `color` as #rrggbb, its opacity mixed into what's under it. */
function over(color: string, under: string): string {
  const at = (c: string, i: number) => Number.parseInt(c.slice(i, i + 2), 16);
  const alpha = color.length > 7 ? at(color, 7) / 255 : 1;
  return `#${[1, 3, 5]
    .map((i) => Math.round(at(color, i) * alpha + at(under, i) * (1 - alpha)))
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("")}`;
}

/** The text a scheme's colors make hard to read, by what it is; empty where all of it has contrast enough. */
export function hardToRead(colors: Colors): string[] {
  const bg = colors.bg.slice(0, 7);
  const on = (text: string, back: string, least: number) => {
    const ground = over(back, bg);
    return contrast(over(text, ground), ground) < least;
  };
  const backs = [colors.bg, colors.panel, colors.raised, colors.sunk];
  // What's on the sheet is written in Swiss's text color, or Paper's on a light sheet (see look.ts).
  const sheetText = PRESETS[isLightSheet(colors.sheet) ? "paper" : "swiss"].colors.fg;
  const checks: [string, boolean][] = [
    ["Text", backs.some((back) => on(colors.fg, back, 4.5))],
    ["Muted text", [colors.bg, colors.panel].some((back) => on(colors.muted, back, 3))],
    ["Links", on(colors.link, colors.bg, 3)],
    ["Text on accent", on(colors["accent-fg"], colors.accent, 3)],
    ["Text on selected", on(colors["hl-fg"], colors.hl, 3)],
    ["Text on danger", on(colors["danger-fg"], colors.danger, 3)],
    ["Errors", on(colors.danger, colors.bg, 3)],
    ["Chat answers", on(sheetText, colors.sheet, 4.5)],
  ];
  return checks.flatMap(([name, bad]) => (bad ? [name] : []));
}
