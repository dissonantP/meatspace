import { z } from "zod";

/**
 * The ready-made parts an agent can put in a chat reply, in OpenUI Lang (a fenced `openui` block). This is the one list
 * of them: the parser takes each part's arguments in the order its fields are written here, and every value is checked
 * against them. What agents are told about them is in the server's chain/reply-format.ts.
 */

const LIMITS = { text: 600, rows: 40, columns: 8, options: 6, details: 4, points: 24, parts: 12 };

/** An argument left out, or written as `null`. */
const maybe = <T extends z.ZodType>(value: T) => z.preprocess((v) => v ?? undefined, value.optional());
const said = z.union([z.string().max(LIMITS.text), z.number().finite().transform(String)]);
const word = said.refine((s) => s.trim() !== "", "empty");
/** A button's text, which a click puts in the message box: what's seen is what lands, and never a slash command. */
const name = word.refine((s) => s.length <= 80 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|^\s*\//u.test(s), "not a button's text");
const tone = maybe(z.enum(["good", "warn", "bad"]));

/** `[label, detail?, state?]` */
const row = z.preprocess(
  (v) => (Array.isArray(v) && v.length && v.length <= 3 ? [v[0], v[1], v[2]] : v),
  z.tuple([word, maybe(said), maybe(z.enum(["done", "now", "next", "ok", "bad"]))]),
);
const rows = z.array(row).min(1).max(LIMITS.rows);

export const PARTS = {
  Figure: z.object({ value: word, note: maybe(said), tone }),
  Note: z.object({ text: word, tone }),
  List: z.object({ rows, title: maybe(said) }),
  Steps: z.object({ rows, title: maybe(said) }),
  // A cell with no column, or a value with no label, would be dropped without a word: such a block stays code.
  Table: z
    .object({
      columns: z.array(said).min(1).max(LIMITS.columns),
      rows: z.array(z.array(said).min(1).max(LIMITS.columns)).min(1).max(LIMITS.rows),
      title: maybe(said),
      pick: maybe(said),
    })
    .refine((t) => t.rows.every((r) => r.length <= t.columns.length), "more cells than columns"),
  Chart: z
    .object({
      kind: z.enum(["bar", "line"]),
      labels: z.array(said).min(1).max(LIMITS.points),
      values: z.array(z.number().finite().nonnegative()).min(1).max(LIMITS.points),
      title: maybe(said),
      unit: maybe(said),
      pick: maybe(said),
    })
    .refine((c) => c.labels.length === c.values.length, "a label for each value"),
  Choice: z.object({
    question: word,
    /** `[name, detail...]`: the name is the button's text, and all that lands in the message box. */
    options: z
      .array(
        z
          .array(said)
          .min(1)
          .max(1 + LIMITS.details)
          .refine((o) => name.safeParse(o[0]).success, "not a button's text"),
      )
      .min(1)
      .max(LIMITS.options),
    pick: maybe(said),
  }),
};

export type PartName = keyof typeof PARTS;
export type Part = { [N in PartName]: { part: N } & z.output<(typeof PARTS)[N]> }[PartName];

export const MAX_PARTS = LIMITS.parts;
/** A block longer than this isn't read. */
export const MAX_SOURCE = 16_000;
