import type { QuestionItem } from "@meatspace/shared";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { Switch, TextField } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import {
  answerOf,
  type ChoiceField,
  type ChoiceValue,
  choiceValue,
  type FormValues,
  fieldsOf,
  isReady,
  type PlainField,
} from "./questionForm";
import "./question-card.css";

/**
 * An agent's question (e.g. Claude's AskUserQuestion) as a form: each question with its options, each
 * option with its description, plus Other with a text field. Send is off until every question is answered.
 * A lone question's title heads the card, over its message; when the questions carry their own text, the
 * message is only a muted line. It opens scrolled to its top, so a tall card
 * shows its first question, unless you're scrolled up.
 */
export function QuestionCard({ spaceId, question }: { spaceId: string; question: QuestionItem }) {
  const fields = fieldsOf(question.requestedSchema);
  const [values, setValues] = useState<FormValues>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    // Not scrollIntoView, which crashed Chromium's renderer here. The log clamps it, so a short card stays at the bottom.
    const card = ref.current;
    const log = card?.closest<HTMLElement>(".ms-chat-log");
    // Not while you're scrolled up reading something else.
    if (card && log && log.dataset.following !== "false")
      log.scrollTop += card.getBoundingClientRect().top - log.getBoundingClientRect().top;
  }, []);
  const [lone] = fields.length === 1 && !fields[0]?.prompt ? fields : [];
  const set = (key: string, value: FormValues[string] | undefined) =>
    setValues(({ [key]: _, ...rest }) => (value === undefined ? rest : { ...rest, [key]: value }));

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await spaceAgentApi(spaceId).answerQuestion(question.requestId, answerOf(fields, values));
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  };

  return (
    <form ref={ref} className="ms-ask" aria-label={`Question: ${question.message}`} onSubmit={send}>
      <div className="ms-ask-head">
        {lone?.title && <span className="ms-ask-title">{lone.title}</span>}
        <p className={fields.some((f) => f.prompt) ? "ms-ask-message muted" : "ms-ask-message"}>{question.message}</p>
      </div>
      {fields.map((f) =>
        f.kind === "choice" ? (
          <Choices
            key={f.key}
            field={f === lone ? { ...f, title: undefined } : f}
            value={choiceValue(values, f.key)}
            onChange={(v) => set(f.key, v)}
          />
        ) : (
          <Plain key={f.key} field={f} value={values[f.key]} onChange={(v) => set(f.key, v)} />
        ),
      )}
      <div className="ms-ask-actions">
        <button type="submit" className="primary" disabled={busy || !isReady(fields, values)}>
          Send
        </button>
      </div>
      {error && <ErrorState message={error} />}
    </form>
  );
}

/** A question's heading: its short title, then the question itself. */
function Heading({ title, prompt }: { title?: string; prompt?: string }) {
  return (
    <legend className="ms-ask-legend">
      {title && <span className="ms-ask-title">{title}</span>}
      {prompt && <span className="ms-ask-prompt">{prompt}</span>}
    </legend>
  );
}

/**
 * A question's options, as radios or (multi-select) checkboxes, then Other with its text field. Typing
 * in Other picks it; in a single-select, Other and the options exclude each other.
 */
function Choices({
  field,
  value,
  onChange,
}: {
  field: ChoiceField;
  value: ChoiceValue;
  onChange: (value: ChoiceValue) => void;
}) {
  const name = useId();
  const type = field.multi ? "checkbox" : "radio";
  const otherOn = value.other !== undefined;
  const pick = (choice: string, on: boolean) =>
    field.multi
      ? onChange({ ...value, picks: on ? [...value.picks, choice] : value.picks.filter((p) => p !== choice) })
      : onChange({ picks: [choice] });
  const setOther = (other: string | undefined) =>
    onChange({ picks: field.multi ? value.picks : other === undefined ? value.picks : [], other });

  return (
    <fieldset className="ms-ask-q">
      {(field.title || field.prompt) && <Heading title={field.title} prompt={field.prompt} />}
      {field.choices.map((c) => (
        <label key={c.value} className="ms-ask-opt">
          <input
            type={type}
            name={name}
            checked={value.picks.includes(c.value)}
            onChange={(e) => pick(c.value, e.currentTarget.checked)}
          />
          <span className="ms-ask-opt-text">
            <span>{c.label}</span>
            {c.description && <span className="ms-ask-opt-desc">{c.description}</span>}
          </span>
        </label>
      ))}
      {field.other && (
        <div className="ms-ask-opt ms-ask-other">
          <input
            type={type}
            name={name}
            aria-label="Other"
            checked={otherOn}
            onChange={(e) => setOther(e.currentTarget.checked ? (value.other ?? "") : undefined)}
          />
          <input
            className="ms-ask-other-text"
            placeholder="Other…"
            aria-label="Other answer"
            value={value.other ?? ""}
            onChange={(e) => setOther(e.currentTarget.value)}
          />
        </div>
      )}
    </fieldset>
  );
}

/** A field that isn't a choice: a text or number box, or a switch. */
function Plain({
  field,
  value,
  onChange,
}: {
  field: PlainField;
  value: FormValues[string] | undefined;
  onChange: (value: FormValues[string] | undefined) => void;
}) {
  const label = field.title ?? field.prompt ?? field.key;
  if (field.kind === "boolean") return <Switch label={label} checked={value === true} onChange={onChange} />;
  const number = field.kind !== "string";
  return (
    <TextField
      label={label}
      type={number ? "number" : "text"}
      step={field.kind === "integer" ? 1 : undefined}
      required={field.required}
      value={typeof value === "string" || typeof value === "number" ? value : ""}
      onChange={(e) => {
        const v = e.currentTarget.value;
        onChange(v === "" ? undefined : number ? Number(v) : v);
      }}
    />
  );
}
