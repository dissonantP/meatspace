import { z } from "zod";

/**
 * The parts an agent can put in a chat reply, in OpenUI Lang (a fenced `openui` block). This is the one definition of
 * each: its arguments (the parser takes them in the order the fields are written here, and every value is checked
 * against them), its plain Markdown form, and what agents are told about it. The web draws it (replies/Parts.tsx).
 * Any part but Card goes in LEAVES; themes style every part's tile, so a new one needs no theme of its own.
 */

const LIMITS = {
  text: 600,
  code: 2000,
  steps: 10,
  rows: 40,
  columns: 8,
  options: 6,
  details: 4,
  points: 24,
  inCard: 8,
  /** On the board itself, and in all, cards' own included. */
  parts: 12,
  all: 24,
};

/** An argument left out, or written as `null`. */
const maybe = <T extends z.ZodType>(value: T) => z.preprocess((v) => v ?? undefined, value.optional());
const said = z.union([z.string().max(LIMITS.text), z.number().finite().transform(String)]);
const word = said.refine((s) => s.trim() !== "", "empty");
/** A button's text, which a click puts in the message box: what's seen is what lands, and never a slash command. */
const name = word.refine((s) => s.length <= 80 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|^\s*\//u.test(s), "not a button's text");
/** Text to copy: no control or direction characters, so what's pasted is what was read. Nor both kinds of code fence,
 * which the plain form (fenced, below) couldn't hold. */
const code = z
  .string()
  .max(LIMITS.code)
  .refine((s) => s.trim() !== "" && !/(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s), "not text to copy")
  .refine((s) => !(s.includes("```") && s.includes("~~~")), "not text to copy");
const tone = maybe(z.enum(["good", "warn", "bad"]));
/** A thing to do: its words, or `[words, command?]`. */
const step = z.preprocess(
  (v) => (typeof v === "string" ? [v, undefined] : Array.isArray(v) && v.length === 1 ? [v[0], undefined] : v),
  z.tuple([word, maybe(code)]),
);
/** `[label, detail?, state?]` */
const row = z.preprocess(
  (v) => (Array.isArray(v) && v.length && v.length <= 3 ? [v[0], v[1], v[2]] : v),
  z.tuple([
    word,
    maybe(said),
    // A tile's tones are taken for states too: agents write them.
    maybe(
      z.preprocess(
        (v) => (v === "good" ? "ok" : v === "warn" ? "now" : v),
        z.enum(["done", "now", "next", "ok", "bad"]),
      ),
    ),
  ]),
);
const rows = z.array(row).min(1).max(LIMITS.rows);
type Row = z.output<typeof row>;

const line = (s: string) => s.replace(/\s+/g, " ").trim();
const cell = (s: string) => line(s).replaceAll("|", "\\|");
const titled = (title: string | undefined, body: string) => (title ? `**${line(title)}**\n\n${body}` : body);
const table = (columns: string[], cells: string[][]) =>
  [columns, columns.map(() => "---"), ...cells]
    .map((r) => `| ${columns.map((_, i) => cell(r[i] ?? "")).join(" | ")} |`)
    .join("\n");
const PICKED = " (my pick)";
const rowText = ([label, detail, state]: Row) =>
  `- ${line(label)}${detail ? `: ${line(detail)}` : ""}${state ? ` (${state === "ok" ? "OK" : state})` : ""}`;
/** A code fence nothing in the text closes. Tildes where there are backticks, since what reads code (styling.ts) only knows fences of three. */
export function fenced(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const marks = longest > 2 && !text.includes("~~~") ? "~~~" : "`".repeat(longest + 1);
  return `${marks}\n${text.replace(/\n$/, "")}\n${marks}`;
}

type Definition<A extends z.ZodType> = {
  args: A;
  /** What agents are told: the part as written, and when it's the one to use. */
  told: string;
  /** As plain Markdown: what a summary, a notification or a voice gets. */
  text: (part: z.output<A>) => string;
  /** Takes a whole line of the board. */
  wide?: boolean;
};
const define = <A extends z.ZodType>(definition: Definition<A>) => definition;

const LEAVES = {
  Do: define({
    args: z.object({
      steps: z.preprocess((v) => (typeof v === "string" ? [v] : v), z.array(step).min(1).max(LIMITS.steps)),
      title: z.preprocess(
        (v) => v ?? "Do this now",
        word.refine((s) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s), "not a title"),
      ),
    }),
    told: 'Do(steps, title): the user\'s own steps, made to stand out. steps is one string, or a list in order. A step with a command is [words, command], which puts the command under the words with a copy button; one command a step, never a command as a step of its own. title is "Do this now" unless you give one.',
    text: (p) => {
      const numbered = p.steps.length > 1;
      const steps = p.steps.map(([words, command], i) => {
        const at = numbered ? `${i + 1}. ` : "";
        const under = command ? `\n\n${fenced(command).replace(/^/gm, " ".repeat(at.length))}` : "";
        return `${at}${line(words)}${under}`;
      });
      return titled(p.title, steps.join("\n"));
    },
    wide: true,
  }),
  Code: define({
    args: z.object({ text: code }),
    told: "Code(text): other text to copy, as it is (\\n for a new line), such as a command nobody has to run now or lines for a file.",
    text: (p) => fenced(p.text),
    wide: true,
  }),
  Figure: define({
    args: z.object({ value: word, note: maybe(said), tone }),
    told: 'Figure(value, note, tone): the answer, large, a few words ("Yes.", "4 of 6 done."), with one short sentence of why. tone: "good", "warn" or "bad".',
    text: (p) => [`**${line(p.value)}**`, p.note && line(p.note)].filter(Boolean).join(" "),
    wide: true,
  }),
  Note: define({
    args: z.object({ text: word, tone }),
    told: 'Note(text, tone): a sentence or two that mustn\'t be missed; "warn" or "bad" for a problem, a risk or bad news.',
    text: (p) => p.text.trim(),
    wide: true,
  }),
  List: define({
    args: z.object({ rows, title: maybe(said) }),
    told: 'List(rows, title): rows are [label, detail, state], for items you could count or tick off, such as checks or files touched, each detail a few words. Never for explaining: no made-up label on each sentence. state is "done", "now", "next", "ok", "bad" or null.',
    text: (p) => titled(p.title, p.rows.map(rowText).join("\n")),
  }),
  Steps: define({
    args: z.object({ rows, title: maybe(said) }),
    told: "Steps(rows, title): the same rows with a progress bar, for work already under way.",
    text: (p) => {
      const done = p.rows.filter(([, , state]) => state === "done").length;
      return titled(p.title, `${done} of ${p.rows.length} done.\n\n${p.rows.map(rowText).join("\n")}`);
    },
  }),
  // A cell with no column, or a value with no label, would be dropped without a word: such a block stays code.
  Table: define({
    args: z
      .object({
        columns: z.array(said).min(1).max(LIMITS.columns),
        rows: z.array(z.array(said).min(1).max(LIMITS.columns)).min(1).max(LIMITS.rows),
        title: maybe(said),
        pick: maybe(said),
      })
      .refine((t) => t.rows.every((r) => r.length <= t.columns.length), "more cells than columns"),
    told: "Table(columns, rows, title, pick): only rows compared on the same columns, never labels beside remarks; as few columns as do it; the user can sort it; pick is the first cell of the row you'd take.",
    text: (p) =>
      titled(
        p.title,
        table(
          p.columns,
          p.rows.map(([first = "", ...rest]) => [first === p.pick ? first + PICKED : first, ...rest]),
        ),
      ),
    wide: true,
  }),
  Chart: define({
    args: z
      .object({
        kind: z.enum(["bar", "line"]),
        labels: z.array(said).min(1).max(LIMITS.points),
        values: z.array(z.number().finite().nonnegative()).min(1).max(LIMITS.points),
        title: maybe(said),
        unit: maybe(said),
        pick: maybe(said),
      })
      .refine((c) => c.labels.length === c.values.length, "a label for each value"),
    told: 'Chart(kind, labels, values, title, unit, pick): "bar" or "line", when the sizes themselves are the point.',
    text: (p) =>
      titled(
        p.title,
        p.labels
          .flatMap((label, i) => {
            const value = p.values[i];
            const unit = p.unit ? ` ${p.unit}` : "";
            return value === undefined ? [] : [`- ${line(label)}: ${value}${unit}${label === p.pick ? PICKED : ""}`];
          })
          .join("\n"),
      ),
  }),
  Choice: define({
    args: z.object({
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
    told: "Choice(question, options, pick): whenever you ask the user to decide between options. options are [name, fact, fact]; clicking one puts its name in their message box, so make names answer the question by themselves.",
    // The question last, so it reads as what the reply asks.
    text: (p) => {
      const options = p.options.map(([name = "", ...details]) => {
        const facts = details.filter(Boolean);
        const more = facts.length ? `: ${facts.map(line).join(", ")}` : "";
        return `- ${line(name)}${name === p.pick ? PICKED : ""}${more}`;
      });
      return `${options.join("\n")}\n\n${line(p.question)}`;
    },
    wide: true,
  }),
};

type Of<D extends Record<string, Definition<z.ZodType>>> = {
  [N in keyof D]: { part: N } & z.output<D[N]["args"]>;
}[keyof D];
/** What a card can hold: any part but a card. */
export type Leaf = Of<typeof LEAVES>;

/** A part's plain Markdown. */
export const partText = (p: Part): string => (PARTS[p.part] as unknown as { text: (p: Part) => string }).text(p);

export const PARTS = {
  ...LEAVES,
  Card: define({
    args: z.object({
      parts: z.array(z.custom<Leaf>()).min(1).max(LIMITS.inCard),
      title: maybe(said),
      tone,
    }),
    told: "Card(parts, title, tone): parts under one title, such as one way forward with its command and warning; cards stand side by side where there's room. Things compared on the same points are one Table instead. No card inside a card.",
    text: (p): string => titled(p.title, p.parts.map(partText).join("\n\n")),
  }),
};

export type PartName = keyof typeof PARTS;
export type Part = Leaf | ({ part: "Card" } & z.output<(typeof PARTS)["Card"]["args"]>);

export const MAX_PARTS = LIMITS.parts;
export const MAX_ALL_PARTS = LIMITS.all;
/** A block longer than this isn't read. */
export const MAX_SOURCE = 16_000;
