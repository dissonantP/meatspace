import type { acp } from "@meatspace/shared";
import { expect, test } from "vitest";
import { answerOf, answerText, fieldsOf, isReady } from "./questionForm";

// Two questions as the Claude adapter asks AskUserQuestion's (its askUserQuestionsToCreateRequest).
const schema: acp.ElicitationSchema = {
  type: "object",
  properties: {
    question_0: {
      type: "string",
      title: "Database",
      description: "Which database?",
      oneOf: [
        { const: "Postgres", title: "Postgres", description: "Relational" },
        { const: "SQLite", title: "SQLite" },
      ],
    },
    question_0_custom: { type: "string", title: "Other" },
    question_1: {
      type: "array",
      title: "Extras",
      description: "Which extras?",
      items: { anyOf: [{ const: "Redis", title: "Redis" }] },
    },
    question_1_custom: { type: "string", title: "Other" },
  },
};

test("each select is a question with its options and its Other; Other's own field isn't a field", () => {
  expect(fieldsOf(schema)).toEqual([
    {
      kind: "choice",
      key: "question_0",
      title: "Database",
      prompt: "Which database?",
      multi: false,
      choices: [
        { value: "Postgres", label: "Postgres", description: "Relational" },
        { value: "SQLite", label: "SQLite", description: undefined },
      ],
      other: "question_0_custom",
    },
    expect.objectContaining({ kind: "choice", key: "question_1", multi: true, other: "question_1_custom" }),
  ]);
});

test("every question needs a pick or Other's text; the answer puts Other's text in its own field", () => {
  const fields = fieldsOf(schema);
  expect(isReady(fields, { question_0: { picks: ["SQLite"] } })).toBe(false);
  expect(isReady(fields, { question_0: { picks: ["SQLite"] }, question_1: { picks: [], other: " " } })).toBe(false);
  const values = { question_0: { picks: [], other: " Mongo " }, question_1: { picks: ["Redis"], other: "Kafka" } };
  expect(isReady(fields, values)).toBe(true);
  expect(answerOf(fields, values)).toEqual({
    action: "accept",
    content: { question_0_custom: "Mongo", question_1: ["Redis"], question_1_custom: "Kafka" },
  });
});

test("plain fields are needed only when required", () => {
  const form: acp.ElicitationSchema = {
    type: "object",
    required: ["name", "ok"],
    properties: { name: { type: "string", title: "Name" }, age: { type: "integer" }, ok: { type: "boolean" } },
  };
  const fields = fieldsOf(form);
  expect(isReady(fields, {})).toBe(false);
  expect(isReady(fields, { name: "Ann" })).toBe(true);
  // A switch left alone is off.
  expect(answerOf(fields, { name: "Ann", age: 3 })).toEqual({
    action: "accept",
    content: { name: "Ann", age: 3, ok: false },
  });
});

test("an answer reads as each question's title and answer; a single question's as just its answer", () => {
  expect(answerText(schema, { question_0: "Postgres", question_1: ["Redis"], question_1_custom: "Kafka" })).toBe(
    "Database: Postgres\nExtras: Redis, Kafka",
  );
  const one: acp.ElicitationSchema = {
    type: "object",
    properties: { q: { type: "string", oneOf: [{ const: "a", title: "Apple" }] } },
  };
  expect(answerText(one, { q: "a" })).toBe("Apple");
  // Logged before 105, without its form; or cut short in the log, so it fits no field.
  expect(answerText({ type: "object", properties: {} }, { answer: "red" })).toBe("red");
  expect(answerText(schema, { answer: '{"question_0_custom":"lo…' })).toBe('{"question_0_custom":"lo…');
});
