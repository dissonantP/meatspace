import { z } from "zod";

/**
 * Every color token the App's CSS uses (`web/src/ui/tokens.css`), grouped as the scheme editor lists them: what a color
 * scheme is made of, and what an agent asked for one answers with (`POST /api/scheme`).
 */
export const TOKEN_GROUPS = [
  {
    name: "Backgrounds",
    tokens: [
      ["bg", "App"],
      ["panel", "Panel"],
      ["raised", "Raised"],
      ["sunk", "Sunken"],
      ["sheet", "Chat answer sheet"],
      ["overlay", "Behind dialogs"],
      ["shadow", "Shadow"],
    ],
  },
  {
    name: "Text",
    tokens: [
      ["fg", "Text"],
      ["muted", "Muted text"],
      ["accent-fg", "Text on accent"],
      ["danger-fg", "Text on danger"],
      ["link", "Links"],
    ],
  },
  {
    name: "Borders",
    tokens: [
      ["border", "Border"],
      ["border-strong", "Strong border"],
      ["hair", "Divider"],
      ["sheet-line", "Answer outline"],
      ["tree", "Tree lines"],
    ],
  },
  {
    name: "Selection",
    tokens: [
      ["hl", "Selected fill"],
      ["hl-fg", "Text on selected"],
    ],
  },
  {
    name: "Accent",
    tokens: [
      ["accent", "Accent"],
      ["accent-wash", "Accent wash"],
    ],
  },
  {
    name: "States",
    tokens: [
      ["st-working", "Working"],
      ["st-idle", "Idle"],
      ["st-blocked", "Blocked"],
      ["st-new", "New updates"],
      ["ok", "Success"],
      ["danger", "Danger"],
      ["danger-wash", "Danger wash"],
      ["danger-line", "Danger outline"],
    ],
  },
  {
    name: "Space colors",
    tokens: [
      ["sc-red", "Red"],
      ["sc-amber", "Amber"],
      ["sc-green", "Green"],
      ["sc-cyan", "Cyan"],
      ["sc-blue", "Blue"],
      ["sc-violet", "Violet"],
      ["sc-pink", "Pink"],
      ["sc-slate", "Slate"],
    ],
  },
] as const;

export type ColorToken = (typeof TOKEN_GROUPS)[number]["tokens"][number][0];
export const COLOR_TOKENS: ColorToken[] = TOKEN_GROUPS.flatMap((g) => g.tokens.map(([k]) => k));

/** A color as the editor takes it: #rrggbb, or #rrggbbaa with its opacity. */
export const HEX_COLOR = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

export type Colors = Record<ColorToken, string>;

/** A color per token and nothing else: any other key is dropped, anything but a hex color refused. */
export const SchemeColors = z.object(
  Object.fromEntries(COLOR_TOKENS.map((token) => [token, z.string().regex(HEX_COLOR).toLowerCase()])) as Record<
    ColorToken,
    z.ZodString
  >,
);

export const SchemeRequest = z.strictObject({
  /** The look, or the change to it, in the user's words. */
  description: z.string().trim().min(1).max(1000),
  /** The colors as they are now. */
  colors: SchemeColors,
});
export type SchemeRequest = z.infer<typeof SchemeRequest>;

export const SchemeAnswer = z.object({ colors: SchemeColors });
