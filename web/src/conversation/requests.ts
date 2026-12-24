import type { acp, PermissionItem, QuestionAnswer, WaitingRequest } from "@meatspace/shared";
import { contextOf } from "../chat/PermissionCard";
import { answerOf, type ChoiceField, type FormField, type FormValues, fieldsOf } from "../chat/questionForm";
import { speakable } from "./speakable";

/**
 * A permission request or question, asked and answered aloud. A permission is allowed only by the
 * whole of one set phrase, once, never "always"; anything else leaves it waiting.
 */
export const ALLOW_PHRASE = "approve permission";
const DENY = ["deny", "deny it", "deny permission", "no", "reject"];
const SKIP = ["skip question", "skip the question"];

export type Outcome =
  /** The words didn't answer it. */
  | { kind: "unclear" }
  /** More of the form to ask. */
  | { kind: "more"; step: Step }
  | { kind: "permission"; optionId: string; say: string }
  | { kind: "question"; answer: QuestionAnswer; say: string };

/** Where an answer has got to: the field being asked, and those answered. */
export type Step = { field: number; values: FormValues };

export const FIRST: Step = { field: 0, values: {} };

/** Lower case, without punctuation. */
export const normalize = (said: string) =>
  said
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

export function prompt(request: WaitingRequest, step: Step): string {
  if (request.kind === "permission") return permissionPrompt(request);
  const fields = fieldsOf(request.requestedSchema);
  const field = fields[step.field];
  const lead = step.field === 0 ? `A question. ${speakable(request.message)}` : "Next question.";
  return field ? `${lead}\n${fieldPrompt(field)}\nYour turn.` : `${lead}\nYour turn.`;
}

/** What a kind of call is, in words the agent didn't write. */
const KINDS: Partial<Record<acp.ToolKind, string>> = {
  execute: "run a command",
  edit: "change a file",
  delete: "delete something",
  move: "move something",
  fetch: "fetch from the web",
  read: "read a file",
};
/** Longer than this can't be followed by ear. */
const LONGEST = 200;
/** What a voice says as written: no shell symbols, line breaks or hidden characters. */
const SAYABLE = /^[\w \-./:=,@+"']+$/;

/**
 * Everything that would run or be touched, as it is (paths and all), if all of it can be said. Undefined
 * if any of it would be left out or misheard: more arguments, a diff, symbols, or too much.
 */
function detailOf({ toolCall }: PermissionItem): string | undefined {
  const input = (toolCall.rawInput ?? {}) as Record<string, unknown>;
  const { description, command, file_path, url, timeout: _, run_in_background: __, ...rest } = input;
  if (Object.keys(rest).length) return undefined;
  const main = [command, file_path, url].filter((v) => v !== undefined);
  const content = (toolCall.content ?? []).map((c) =>
    c.type === "content" && c.content.type === "text" ? c.content.text : undefined,
  );
  const parts = [...(main.length ? main : [toolCall.title]), ...content.filter((t) => t !== description)];
  if (!parts.every((p) => typeof p === "string")) return undefined;
  const detail = parts.join(". ").trim();
  return detail.length <= LONGEST && SAYABLE.test(detail) ? detail : undefined;
}

function permissionPrompt(request: PermissionItem): string {
  const { description, reason } = contextOf(request);
  const detail = detailOf(request);
  return [
    `Permission needed, to ${KINDS[request.toolCall.kind ?? "other"] ?? "use a tool"}.`,
    description ? `The agent says: ${speakable(description)}` : "",
    reason ? `It was flagged: ${speakable(reason)}` : "",
    detail ? `It is: ${detail}` : "It can't be read out in full. To allow it, leave this mode and look.",
    // Not the last words said, so an echo of them can't be taken for your answer.
    detail ? `Say ${ALLOW_PHRASE} to allow it once, or deny to refuse.` : "Or say deny to refuse.",
    "Your turn.",
  ]
    .filter(Boolean)
    .join("\n");
}

function fieldPrompt(field: FormField): string {
  const about = speakable([field.title, field.prompt].filter(Boolean).join(". "));
  if (field.kind !== "choice") return field.kind === "boolean" ? `${about} Yes or no?` : about;
  const options = field.choices.map((c, i) =>
    speakable(`Option ${i + 1}: ${c.label}${c.description ? `. ${c.description}` : ""}`),
  );
  const how = field.multi ? "Say the numbers you want." : "Say a number.";
  return [about, ...options, field.other ? `${how} Or say something else.` : how].join("\n");
}

export function hear(request: WaitingRequest, step: Step, said: string): Outcome {
  const words = normalize(said);
  if (request.kind === "permission") {
    // Nothing is allowed by voice that couldn't be read out.
    if (words === ALLOW_PHRASE && !detailOf(request)) return { kind: "unclear" };
    return permission(request.options, words);
  }
  if (SKIP.includes(words)) return { kind: "question", answer: { action: "decline" }, say: "Question skipped." };
  const fields = fieldsOf(request.requestedSchema);
  const field = fields[step.field];
  if (!field) return { kind: "unclear" };
  const value = valueFor(field, said.trim(), words);
  if (value === undefined) return { kind: "unclear" };
  const values = { ...step.values, [field.key]: value };
  if (step.field + 1 < fields.length) return { kind: "more", step: { field: step.field + 1, values } };
  return { kind: "question", answer: answerOf(fields, values), say: `Sent: ${heardAs(field, value)}.` };
}

/** The answer as taken, said back. */
function heardAs(field: FormField, value: FormValues[string]): string {
  if (field.kind !== "choice") return String(value);
  const { picks, other } = value as { picks: string[]; other?: string };
  return speakable(other ?? picks.map((p) => field.choices.find((c) => c.value === p)?.label ?? p).join(" and "));
}

function permission(options: acp.PermissionOption[], words: string): Outcome {
  const pick = (kind: acp.PermissionOptionKind, say: string): Outcome => {
    const option = options.find((o) => o.kind === kind);
    return option ? { kind: "permission", optionId: option.optionId, say } : { kind: "unclear" };
  };
  if (words === ALLOW_PHRASE) return pick("allow_once", "Allowed.");
  if (DENY.includes(words)) return pick("reject_once", "Denied.");
  return { kind: "unclear" };
}

function valueFor(field: FormField, said: string, words: string): FormValues[string] | undefined {
  if (!words) return undefined;
  if (field.kind === "choice") return choiceOf(field, said, words);
  if (field.kind === "boolean") return words === "yes" ? true : words === "no" ? false : undefined;
  if (field.kind === "string") return said;
  const number = NUMBERS[words] ?? Number(words);
  return Number.isFinite(number) ? number : undefined;
}

function choiceOf(field: ChoiceField, said: string, words: string): FormValues[string] | undefined {
  const match = (part: string) => {
    const bare = part.replace(/^(?:option|number|the)\s+/, "").replace(/\s+(?:one|option)$/, "");
    const at = NUMBERS[bare] ?? Number(bare);
    return (field.choices[at - 1] ?? field.choices.find((c) => normalize(c.label) === part))?.value;
  };
  const one = match(words);
  if (one !== undefined) return { picks: [one] };
  if (field.multi) {
    const several = words.split(/\s+and\s+|\s+(?=option\b|number\b)/).map(match);
    if (several.every((v) => v !== undefined)) return { picks: several as string[] };
  }
  return field.other ? { picks: [], other: said } : undefined;
}

/** Numbers as recognition writes them, with what it takes them for. */
const NUMBERS: Record<string, number> = Object.fromEntries(
  [
    "1 one first won",
    "2 two second to too",
    "3 three third",
    "4 four fourth for",
    "5 five fifth",
    "6 six sixth",
    "7 seven seventh",
    "8 eight eighth",
    "9 nine ninth",
    "10 ten tenth",
  ].flatMap((line) => {
    const [n, ...names] = line.split(" ");
    return names.map((name) => [name, Number(n)] as const);
  }),
);
