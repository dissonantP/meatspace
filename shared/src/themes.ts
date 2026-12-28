import { z } from "zod";

/**
 * A reply theme an agent made: a closed set of choices over the one markup of the parts, never CSS. The App's own
 * stylesheet (web/src/replies/custom.css) draws each choice, so a theme can't reach outside replies, load anything or
 * run anything. Only hex colors and the words listed here get through.
 */

export const BUILT_IN_THEMES = ["now", "none", "board", "calm", "zine", "terminal", "candy", "dials"] as const;
export type BuiltInTheme = (typeof BUILT_IN_THEMES)[number];

export const MAX_THEMES = 30;

/** No alpha: a color that passes the contrast check is the color that's drawn. */
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a color is #rrggbb");
/** For a light color scheme, then for a dark one. */
const pair = z.tuple([hex, hex]);

const colors = z.strictObject({
  ground: pair,
  ink: pair,
  dim: pair,
  line: pair,
  /** Titles' accent, the picked option, the marked row. */
  main: pair,
  ok: pair,
  now: pair,
  bad: pair,
  /** What a filled tile or option is painted. */
  tile: pair,
});

/** A tile color of a part's own, in place of `tile`. */
const kinds = z.strictObject({
  figure: pair.optional(),
  note: pair.optional(),
  list: pair.optional(),
  steps: pair.optional(),
  table: pair.optional(),
  chart: pair.optional(),
  choice: pair.optional(),
});

export const THEME_COLORS = colors.keyof().options;
export const THEME_KINDS = kinds.keyof().options;

/** What can be chosen besides colors; the first of each is what "no theme" looks like. */
export const THEME_CHOICES = {
  font: ["app", "serif", "archivo", "atkinson", "plex", "inter", "condensed", "mono"],
  /** The face of the titles and the figure. */
  display: ["same", "headline", "heavy", "condensed", "mono", "pixel"],
  size: ["medium", "small"],
  weight: ["regular", "medium"],
  title: ["plain", "caps", "tape", "rule", "frame", "masthead", "inset", "banner"],
  figure: ["large", "sticker", "boxed", "huge"],
  tile: ["none", "outline", "filled", "top", "left"],
  border: ["thin", "thick", "double", "dashed"],
  corners: ["square", "soft", "round"],
  shadow: ["none", "hard"],
  spacing: ["tight", "roomy"],
  progress: ["solid", "blocks", "thin", "ring"],
  marks: ["icon", "badge", "bracket"],
  list: ["plain", "timeline", "ledger", "numbered"],
  chart: ["bars", "gauges", "figures"],
  options: ["outline", "dashed", "filled", "radio", "buttons"],
  pattern: ["none", "lines", "dots", "grid"],
  layout: ["grid", "column", "columns", "poster"],
} as const;

type Choices = {
  [K in keyof typeof THEME_CHOICES]: z.ZodOptional<z.ZodEnum<{ [V in (typeof THEME_CHOICES)[K][number]]: V }>>;
};
const choices = Object.fromEntries(
  Object.entries(THEME_CHOICES).map(([name, values]) => [name, z.enum(values).optional()]),
) as unknown as Choices;

/** WCAG's contrast ratio of two hex colors. */
export function contrast(a: string, b: string): number {
  const light = (color: string) => {
    const [r = 0, g = 0, bl = 0] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(color.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

type Colors = z.infer<typeof colors>;
type Kinds = z.infer<typeof kinds>;

/** What text in these colors can't be read, in words; nothing if all of it can. */
export function unreadable(c: Colors, k: Kinds = {}): string[] {
  const found: string[] = [];
  for (const [at, scheme] of [
    [0, "light"],
    [1, "dark"],
  ] as const) {
    const check = (name: string, text: string, on: string, ground: string, least: number) => {
      const ratio = contrast(text, ground);
      if (ratio < least) found.push(`${scheme}: ${name} on ${on} is ${ratio.toFixed(1)}:1, needs ${least}:1`);
    };
    const grounds = [["ground", c.ground[at]], ["tile", c.tile[at]], ...Object.entries(k).map(([n, p]) => [n, p[at]])];
    for (const [on = "", ground = ""] of grounds) {
      check("ink", c.ink[at], on, ground, 4.5);
      for (const name of ["dim", "main", "ok", "now", "bad"] as const) check(name, c[name][at], on, ground, 3);
    }
    // The picked option and the badge marks are written in the ground's color on these.
    for (const name of ["main", "ok", "bad"] as const) check("ground", c.ground[at], name, c[name][at], 3);
  }
  return found;
}

export const ThemeSpec = z
  .strictObject({ colors: colors.optional(), kinds: kinds.optional(), ...choices })
  .superRefine((spec, ctx) => {
    if (spec.kinds && (!spec.colors || spec.tile !== "filled"))
      ctx.addIssue({ code: "custom", message: "kinds needs colors, and tile filled" });
    if (!spec.colors) return;
    for (const message of unreadable(spec.colors, spec.kinds).slice(0, 8)) ctx.addIssue({ code: "custom", message });
  });
export type ThemeSpec = z.infer<typeof ThemeSpec>;

/** A theme's name is shown in the App's own menu: short, plain text. */
export const ThemeName = z
  .string()
  .normalize("NFKC")
  .trim()
  .min(1)
  .max(30)
  .refine((s) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s), "a name is plain text")
  .refine((s) => !s.endsWith("…") && !s.endsWith("..."), "a name doesn't end in dots")
  .refine(
    (s) => !BUILT_IN_THEMES.some((t) => t === s.toLowerCase() || s.toLowerCase() === "no theme"),
    "a built-in theme has that name",
  );

export const CUSTOM_ID = /^custom-[a-z0-9-]{1,32}$/;
export const CustomTheme = z.strictObject({ id: z.string().regex(CUSTOM_ID), name: ThemeName, spec: ThemeSpec });
export type CustomTheme = z.infer<typeof CustomTheme>;
