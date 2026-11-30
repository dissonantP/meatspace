import type { acp, ChatItem, QuestionAnswer } from "@meatspace/shared";
import { useState } from "react";

export type QuestionValue = acp.ElicitationContentValue;
export type QuestionItem = Extract<ChatItem, { kind: "question" }>;

/** The choices of a single or multi select: titled (`oneOf`/`anyOf`) or plain (`enum`). */
export function choices(schema: object): { value: string; title: string; label: string; description?: string }[] {
  const s = schema as { enum?: string[] | null; oneOf?: acp.EnumOption[] | null; anyOf?: acp.EnumOption[] };
  const titled = s.oneOf ?? s.anyOf;
  if (titled)
    return titled.map((o) => ({
      value: o.const,
      title: o.description ? `${o.title}: ${o.description}` : o.title,
      label: o.title,
      ...(o.description ? { description: o.description } : {}),
    }));
  return (s.enum ?? []).map((v) => ({ value: v, title: v, label: v }));
}

/**
 * The answer being filled in for a structured question (an ACP form elicitation): its fields, the
 * values so far (empty ones left out), whether every required one is filled, and the answer to send.
 * The server checks the answer against the schema.
 */
export type QuestionForm = {
  properties: [string, acp.ElicitationPropertySchema][];
  required: Set<string>;
  values: Record<string, QuestionValue>;
  set: (key: string, value: QuestionValue | undefined) => void;
  ready: boolean;
  answer: () => QuestionAnswer;
};

export function useQuestionForm(item: QuestionItem): QuestionForm {
  const [values, setValues] = useState<Record<string, QuestionValue>>({});
  const properties = Object.entries(item.requestedSchema.properties ?? {});
  const required = new Set(item.requestedSchema.required ?? []);
  const set = (key: string, value: QuestionValue | undefined) =>
    setValues(({ [key]: _, ...rest }) => (value === undefined || value === "" ? rest : { ...rest, [key]: value }));
  return {
    properties,
    required,
    values,
    set,
    ready: [...required].every((k) => values[k] !== undefined),
    answer: (): QuestionAnswer => ({ action: "accept", content: values }),
  };
}
