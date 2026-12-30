import { createHash } from "node:crypto";
import { NEEDS_NOTHING_TOKEN, NEEDS_YOU_TOKEN, type ReplyFormat, type ReplySettings } from "@meatspace/shared";

/**
 * What the session was last told (`toldKey`), if not by its instructions alone; "stale": it must be told again.
 */
export type ToldFormat = string;

export type FormatTold = { get: () => ToldFormat | undefined; set: (told: ToldFormat) => void };

type Told = Pick<ReplySettings, "format" | "prompt">;

/** What every agent is told of the marker that says whether the user is needed (see markerOf). */
export const NEEDS_RULE = `End every reply in chat with ${NEEDS_YOU_TOKEN} or ${NEEDS_NOTHING_TOKEN}, as its very last text; Meatspace takes it out. ${NEEDS_YOU_TOKEN}: your reply asks the user a question, or to choose, approve or do something here, also if you can go on without it; put it again while an earlier request of yours still stands. ${NEEDS_NOTHING_TOKEN}: anything else, such as when they put it off, you only ask whether an explanation was clear or say feedback is welcome, you're waiting, or another space asks them itself. Never put either in a message to another agent.`;

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

/**
 * Hashes of what is told: of the format's instructions, and of the prompt after a ":" if there is one. A change of
 * either is news, to running sessions too.
 */
export const toldKey = ({ format, prompt }: Told): ToldFormat => {
  const key = `${format}@${hash(FORMAT_INSTRUCTIONS[format] + NEEDS_RULE)}`;
  return prompt ? `${key}:${hash(prompt)}` : key;
};

/**
 * Keys stored before they covered the instructions have no "@". These formats' instructions were then as hashed here, so
 * their sessions aren't told them again. `openui`'s have changed since. These are frozen: don't update one after a rewording.
 */
const FIRST_TEXT: Record<string, string> = { text: "6aa140fa5a91", markdown: "1aad6b6af913", html: "1c04b1b2f238" };

const asKey = (told: ToldFormat) =>
  told.replace(/^(text|markdown|html)(?=$|:)/, (format) => `${format}@${FIRST_TEXT[format]}`);

/** A session with nothing stored has only had `html` without a prompt, as first worded. */
export const UNTOLD: ToldFormat = asKey("html");

/**
 * All a session is told about its chat replies: what the format can show, and the user's own prompt on how to write
 * them, with the one statement of which wins.
 */
export const replyInstructions = ({ format, prompt }: Told) =>
  prompt
    ? `${FORMAT_INSTRUCTIONS[format]}\nThe user also wrote this prompt for your chat replies. It decides how they're written, over your output style; the format above still decides what markup they can have.\n<reply-prompt>\n${prompt}\n</reply-prompt>`
    : FORMAT_INSTRUCTIONS[format];

/** Goes with a message once the user's format or prompt isn't what the session was told. */
export function formatNews(settings: Told, told: FormatTold): string | undefined {
  const last = asKey(told.get() ?? UNTOLD);
  const key = toldKey(settings);
  if (last === key) return undefined;
  told.set(key);
  const gone =
    !settings.prompt && last.includes(":")
      ? "\nThe user's earlier prompt for your chat replies no longer applies."
      : "";
  return `The user's settings for your chat replies. This replaces what you were told about them before.\n${replyInstructions(settings)}${gone}\n${NEEDS_RULE}`;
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
  openui: `Your replies in chat are Markdown, and can also show ready-made UI parts that the user sees drawn: a fenced block marked openui, in OpenUI Lang. Use a part whenever it makes the reply quicker to take in, for news and answers as much as for questions: Figure for a result, Steps for progress, List for checks or jobs, Table or Chart for a comparison, Note for a warning, Choice for a decision. What a part doesn't say goes in prose around it. Reasoning, and how or why something works, stay prose: never cut an explanation up into a list or table.
The block's first line is root = Board([...]) naming the parts, then one name = Part(...) line for each. Arguments go by position; write null to skip one. Strings are double-quoted and on one line. They may hold inline Markdown (**bold**, \`code\`, links), except titles, questions, option names and facts, and chart labels and units, which are plain text.
Figure(value, note, tone): the answer, large, a few words ("Yes.", "4 of 6 done.", "Finch."), with one short sentence of why. tone: "good", "warn" or "bad".
Note(text, tone): a sentence or two that mustn't be missed; "warn" or "bad" for a problem, a risk or bad news.
List(rows, title): rows are [label, detail, state], for items you could count or tick off, such as checks, jobs or files touched, each detail a few words. Never for explaining, which includes what changes and what will happen: write that as sentences, in a Markdown list if it helps, without a made-up label on each. state is "done", "now", "next", "ok" or "bad" for a check or a step of work; otherwise null.
Steps(rows, title): the same rows with a progress bar, for work already under way, not for a plan.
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
