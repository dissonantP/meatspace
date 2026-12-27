import { expect, test } from "vitest";
import { Said } from "./holder-says";

const event = (happening: object) => ({
  type: "event",
  event: { session: "s", adapter: "a", n: 1, ...happening },
});
const update = (u: object) => event({ type: "update", update: { sessionId: "s", update: u } });
const takes = (message: unknown) => Said.safeParse(message).success;

test("what an agent on another machine says is checked by ACP's own schema", () => {
  expect(takes(update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi" } }))).toBe(true);
  expect(takes(update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: 5 } }))).toBe(false);
  expect(takes(update({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed" }))).toBe(true);
  expect(takes(update({ sessionUpdate: "tool_call_update", toolCallId: "t", content: "none" }))).toBe(false);
  // Not in the schema, but what the adapters send.
  expect(takes(update({ sessionUpdate: "async_task_started", taskId: "t" }))).toBe(true);
  expect(takes(event({ type: "update", update: { sessionId: "s" } }))).toBe(false);
});

test("what it asks the user is, too, and is passed on whole", () => {
  const params = {
    sessionId: "s",
    toolCall: { toolCallId: "t", title: "Run it" },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    _meta: { ours: true },
  };
  const asked = event({ type: "request", request: "r", kind: "permission", params });
  expect(Said.parse(asked)).toEqual(asked);
  expect(takes(event({ type: "request", request: "r", kind: "permission", params: { ...params, options: 1 } }))).toBe(
    false,
  );
  const question = {
    sessionId: "s",
    mode: "form",
    message: "Which?",
    requestedSchema: { type: "object", properties: { a: { type: "string" } } },
  };
  expect(takes(event({ type: "request", request: "r", kind: "question", params: question }))).toBe(true);
});
