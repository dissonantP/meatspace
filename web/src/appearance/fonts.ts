// Self-hosted, so the App works offline; a font's files load only once something uses it.
import "@fontsource-variable/archivo";
import "@fontsource-variable/inter";
import "@fontsource-variable/ibm-plex-sans";
import "@fontsource-variable/atkinson-hyperlegible-next";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource/ibm-plex-mono/latin-300.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@fontsource/ibm-plex-mono/latin-600.css";

/** A font choice: its name in Settings and the CSS font stack it sets. */
type Font = { label: string; stack: string };

/** The App's text font (`--font`). */
export const TEXT_FONTS = {
  archivo: { label: "Archivo", stack: '"Archivo Variable", system-ui, sans-serif' },
  inter: { label: "Inter", stack: '"Inter Variable", system-ui, sans-serif' },
  plex: { label: "IBM Plex Sans", stack: '"IBM Plex Sans Variable", system-ui, sans-serif' },
  atkinson: { label: "Atkinson Hyperlegible", stack: '"Atkinson Hyperlegible Next Variable", system-ui, sans-serif' },
  system: { label: "System", stack: "system-ui, sans-serif" },
} as const satisfies Record<string, Font>;

/** The code font (`--mono`). */
export const CODE_FONTS = {
  jetbrains: { label: "JetBrains Mono", stack: '"JetBrains Mono Variable", ui-monospace, monospace' },
  plexMono: { label: "IBM Plex Mono", stack: '"IBM Plex Mono", ui-monospace, monospace' },
  system: { label: "System", stack: "ui-monospace, Menlo, Consolas, monospace" },
} as const satisfies Record<string, Font>;

/** The style: the weight of ordinary text (`--fw`). */
export const STYLES = {
  light: { label: "Light", weight: 300 },
  regular: { label: "Regular", weight: 400 },
  medium: { label: "Medium", weight: 500 },
} as const;

export type TextFont = keyof typeof TEXT_FONTS;
export type CodeFont = keyof typeof CODE_FONTS;
export type Style = keyof typeof STYLES;
