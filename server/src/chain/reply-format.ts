import type { ReplyFormat } from "@meatspace/shared";

/** What the session was last told, if not by its instructions alone; "stale": it must be told again. */
export type ToldFormat = ReplyFormat | "stale";

export type FormatTold = { get: () => ToldFormat | undefined; set: (told: ToldFormat) => void };

/** Goes with a message once the user's format isn't the one the session was told. */
export function formatNews(format: ReplyFormat, told: FormatTold): string | undefined {
  if ((told.get() ?? "html") === format) return undefined;
  told.set(format);
  return `The user's setting for how chat replies are formatted. This replaces what you were told about it before.\n${FORMAT_INSTRUCTIONS[format]}`;
}

const WHERE = "It only shows in chat replies, not in messages to other agents.";
/** The format decides the markup, so that what other instructions say of colors or layout doesn't fight it. */
const DECIDES = "This decides what markup a reply has, over what your other instructions say about colors or layout.";

/**
 * What an agent is told about how its chat replies can be formatted: only about the format the user has on. It says what
 * can be shown; how to write is the user's to say, beyond which of prose, a list or a table suits what's said. The `openui` parts are defined in shared/src/parts/schema.ts.
 */
export const FORMAT_INSTRUCTIONS: Record<ReplyFormat, string> = {
  text:
    "Your replies in chat are plain text: no Markdown, HTML or other markup. Separate lines that must stay apart with a blank line. " +
    DECIDES,
  markdown:
    "Your replies in chat are Markdown (GitHub flavour): headings, lists, tables, quotes, code. HTML isn't rendered. " +
    DECIDES,
  html: `Your replies in chat are Markdown and can have HTML with inline CSS in them, for any colors, fonts, sizes, boxes and layouts, e.g. <span style="color:teal">text</span>. <mark>, class="ok", "bad", "warn" or "muted", and in a style var(--ok), var(--danger), var(--accent), var(--muted), var(--panel), var(--border), var(--sc-red) (or amber, green, cyan, blue, violet, pink, slate) take their colors from the user's color scheme. Text colors are adjusted to stay readable; on a background of your own, text is black or white unless you give it a fixed color. Markdown inside a block tag needs a blank line before and after it. Scripts, pictures, positioning, transforms and animations are left out, and links keep their own look. ${WHERE}`,
  openui: `Your replies in chat are Markdown, and can also show ready-made UI parts that the user sees drawn: a fenced block marked openui, in OpenUI Lang. Choose by what the content is: prose for reasoning and things that hang together, a list for separate items, a table only for rows compared on the same columns, and another part when a result, progress, numbers or a decision for the user reads better drawn. Prose is often the best answer.
The block's first line is root = Board([...]) naming the parts, then one name = Part(...) line for each. Arguments go by position; write null to skip one. Strings are double-quoted and on one line. They may hold inline Markdown (**bold**, \`code\`, links), except titles, questions, option names and facts, and chart labels and units, which are plain text.
Figure(value, note, tone): the answer, large, a few words ("Yes.", "4 of 6 done.", "Finch."), with one short sentence of why. tone: "good", "warn" or "bad".
Note(text, tone): a sentence or two; "warn" or "bad" for a problem or bad news.
List(rows, title): rows are [label, detail, state], state "done", "now", "next", "ok" or "bad". For checks, findings, changes, things in order of time; a state is only for a check or a step of work, so write null for plain items (places to look, ideas, facts).
Steps(rows, title): the same rows with a progress bar, for work under way.
Table(columns, rows, title, pick): only rows compared on the same columns, never labels beside remarks; as few columns as do it (8 at most); the user can sort it; pick is the first cell of the row you'd take.
Chart(kind, labels, values, title, unit, pick): "bar" or "line", when the sizes themselves are the point.
Choice(question, options, pick): whenever you ask the user to decide between options. options are [name, fact, fact]; clicking one puts its name in their message box, so make names answer the question by themselves.
Say each thing once, never a board's summary in prose, and keep a board small, usually one or two parts.
Example, "did the deploy work?":
\`\`\`openui
root = Board([a, b])
a = Figure("Yes.", "It's live, and the smoke check passed.", "good")
b = List([["Build", "2 min", "done"], ["Tests", "412 passed", "done"], ["Old cache", "still to clear", "next"]], "What ran")
\`\`\`
Example, a decision:
\`\`\`openui
root = Board([why, ask])
why = Note("The server fills up in about 8 months, and moving photos later means downtime.")
ask = Choice("Where should photos go?", [["Cloud storage", "$6 a month", "backups included"], ["Our server", "free", "we run backups"]], "Cloud storage")
\`\`\`
${DECIDES} ${WHERE}`,
};
