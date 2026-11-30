import type { acp, QuestionAnswer } from "@meatspace/shared";
import type { FormEvent } from "react";
import { choices, type QuestionItem, useQuestionForm, type QuestionValue as Value } from "../../questions";

/**
 * A structured question (an ACP form elicitation), rendered plainly from its schema. The server
 * checks the answer; fields left empty are left out.
 */
export function Question({ item, onAnswer }: { item: QuestionItem; onAnswer: (answer: QuestionAnswer) => void }) {
  const { properties, required, values, set, answer } = useQuestionForm(item);

  function submit(e: FormEvent) {
    e.preventDefault();
    onAnswer(answer());
  }

  return (
    <form onSubmit={submit}>
      <b>question</b> {item.message}
      {item.outcome ? (
        <div>
          {item.outcome.action}
          {item.outcome.action === "accept" && `: ${JSON.stringify(item.outcome.content)}`}
        </div>
      ) : (
        <>
          {properties.map(([key, schema]) => (
            <fieldset key={key}>
              <legend>
                {typeof schema.title === "string" ? schema.title : key}
                {required.has(key) && " *"}
              </legend>
              {typeof schema.description === "string" && <div>{schema.description}</div>}
              <Field name={key} schema={schema} value={values[key]} onChange={(v) => set(key, v)} />
            </fieldset>
          ))}
          <button type="submit">Answer</button>{" "}
          <button type="button" onClick={() => onAnswer({ action: "decline" })}>
            Decline
          </button>{" "}
          <button type="button" onClick={() => onAnswer({ action: "cancel" })}>
            Cancel
          </button>
        </>
      )}
    </form>
  );
}

function Field({
  name,
  schema,
  value,
  onChange,
}: {
  name: string;
  schema: acp.ElicitationPropertySchema;
  value: Value | undefined;
  onChange: (value: Value | undefined) => void;
}) {
  switch (schema.type) {
    case "boolean":
      return <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
    case "number":
    case "integer":
      return (
        <input
          type="number"
          step={schema.type === "integer" ? 1 : "any"}
          value={typeof value === "number" ? value : ""}
          onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
        />
      );
    case "array": {
      const picked = Array.isArray(value) ? value : [];
      return (
        <>
          {choices(schema.items as object).map((c) => (
            <label key={c.value}>
              <input
                type="checkbox"
                checked={picked.includes(c.value)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...picked, c.value] : picked.filter((p) => p !== c.value))
                }
              />
              {c.title}{" "}
            </label>
          ))}
        </>
      );
    }
    case "string": {
      const options = choices(schema);
      if (options.length === 0)
        return <input value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} />;
      return (
        <>
          {options.map((c) => (
            <label key={c.value}>
              <input type="radio" name={name} checked={value === c.value} onChange={() => onChange(c.value)} />
              {c.title}{" "}
            </label>
          ))}
        </>
      );
    }
    default:
      return <code>unsupported field type {schema.type}</code>;
  }
}
