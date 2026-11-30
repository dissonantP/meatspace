import type { acp, QuestionAnswer, QuestionItem } from "@meatspace/shared";
import { choices } from "../questions";

/**
 * A structured question's form (an ACP form elicitation), as the question card shows it. Each choice
 * field (a single or multi select) is one question, which has to be answered; Claude's AskUserQuestion
 * gives each one a free-text `<key>_custom` companion, which becomes that question's Other. The other
 * fields are plain ones, required only if the schema says so.
 */
export type Choice = { value: string; label: string; description?: string };
type Common = { key: string; title?: string; prompt?: string };
export type ChoiceField = Common & { kind: "choice"; multi: boolean; choices: Choice[]; other?: string };
export type PlainField = Common & { kind: "string" | "number" | "integer" | "boolean"; required: boolean };
export type FormField = ChoiceField | PlainField;

const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);

export function fieldsOf(schema: acp.ElicitationSchema): FormField[] {
  const properties = Object.entries(schema.properties ?? {});
  const required = new Set(schema.required ?? []);
  const keys = new Set(properties.map(([k]) => k));
  const selects = new Set(properties.flatMap(([k, p]) => (choicesOf(p).length ? [k] : [])));
  const companion = (key: string) => key.endsWith("_custom") && selects.has(key.slice(0, -"_custom".length));
  return properties.flatMap(([key, p]): FormField[] => {
    const common = { key, title: text(p.title), prompt: text(p.description) };
    const options = choicesOf(p);
    if (options.length)
      return [
        {
          ...common,
          kind: "choice",
          multi: p.type === "array",
          choices: options,
          ...(keys.has(`${key}_custom`) ? { other: `${key}_custom` } : {}),
        },
      ];
    if (companion(key) || p.type === "array") return [];
    return [{ ...common, kind: p.type as PlainField["kind"], required: required.has(key) }];
  });
}

function choicesOf(p: acp.ElicitationPropertySchema): Choice[] {
  const schema = p.type === "array" ? p.items : p.type === "string" ? p : undefined;
  return schema ? choices(schema).map(({ value, label, description }) => ({ value, label, description })) : [];
}

/** What's filled in so far: each choice field's picks and Other, and each plain field's value. */
export type ChoiceValue = { picks: string[]; other?: string };
export type FormValues = Record<string, ChoiceValue | acp.ElicitationContentValue>;

const isChoice = (v: FormValues[string] | undefined): v is ChoiceValue =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const choiceValue = (values: FormValues, key: string): ChoiceValue => {
  const v = values[key];
  return isChoice(v) ? v : { picks: [] };
};

/** Other counts once it has text; an Other picked but left empty answers nothing. */
const otherText = (v: ChoiceValue) => v.other?.trim() || undefined;

/** Whether every question is answered and every required plain field filled. */
export function isReady(fields: FormField[], values: FormValues): boolean {
  return fields.every((f) => {
    if (f.kind === "choice") {
      const v = choiceValue(values, f.key);
      return v.picks.length > 0 || !!otherText(v);
    }
    const v = values[f.key];
    return !f.required || f.kind === "boolean" || (v !== undefined && v !== "");
  });
}

/** The answer to send: picks under each question's key, Other's text under its companion. */
export function answerOf(fields: FormField[], values: FormValues): QuestionAnswer {
  const content: Record<string, acp.ElicitationContentValue> = {};
  for (const f of fields) {
    if (f.kind !== "choice") {
      // A switch left alone is off.
      const v = values[f.key] ?? (f.kind === "boolean" ? false : undefined);
      if (v !== undefined && v !== "" && !isChoice(v)) content[f.key] = v;
      continue;
    }
    const v = choiceValue(values, f.key);
    if (f.multi ? v.picks.length : v.picks[0]) content[f.key] = f.multi ? v.picks : (v.picks[0] as string);
    const other = otherText(v);
    if (f.other && other) content[f.other] = other;
  }
  return { action: "accept", content };
}

/**
 * An answer as your message: each question's answer (its picks by label, then Other's text), one
 * line each, after the question's title when there are several. An answer that fits none of its
 * fields (logged before 105 without its form, or cut short in the log) shows its values.
 */
export function answerText(schema: acp.ElicitationSchema, content: Record<string, unknown>): string {
  const fields = fieldsOf(schema);
  const lines = fields.flatMap((f) => {
    const answer = answerOfField(f, content);
    return answer ? [{ name: f.title ?? f.prompt ?? f.key, answer }] : [];
  });
  if (lines.length === 0) return Object.values(content).map(String).join("\n");
  return lines.length === 1 && fields.length === 1
    ? (lines[0]?.answer ?? "")
    : lines.map((l) => `${l.name}: ${l.answer}`).join("\n");
}

function answerOfField(f: FormField, content: Record<string, unknown>): string | undefined {
  const value = content[f.key];
  if (f.kind !== "choice") return value === undefined ? undefined : String(value);
  const picks = (Array.isArray(value) ? value : value === undefined ? [] : [value]).map(
    (v) => f.choices.find((c) => c.value === v)?.label ?? String(v),
  );
  const other = f.other ? text(content[f.other]) : undefined;
  return [...picks, ...(other ? [other] : [])].join(", ") || undefined;
}

/** Whether the question still waits on an answer. */
export const isOpen = (q: QuestionItem) => !q.outcome && !q.lost;

/** An answered question's answer as your message, or nothing if it was never answered. */
export function answeredText(q: QuestionItem): string | undefined {
  return q.outcome?.action === "accept" ? answerText(q.requestedSchema, q.outcome.content) : undefined;
}
