import { expect, test } from "vitest";
import { activityOf } from "./activity";

test("a tool call's new title is logged, but not the same title again or partial input", () => {
  const shown = (id: string) => (id === "t" ? { toolCallId: id, title: "Preparing file…" } : undefined);
  const update = (changes: object) =>
    activityOf({ sessionUpdate: "tool_call_update", toolCallId: "t", ...changes }, true, shown);
  expect(update({ title: "Write HELLO.md" })).toEqual({ type: "tool_call", toolCallId: "t", title: "Write HELLO.md" });
  expect(update({ title: "Preparing file…" })).toBeUndefined();
  expect(update({ rawInput: { file: "HEL" } })).toBeUndefined();
});

test("a tool call is logged with the agent's name for its tool", () => {
  const _meta = { claudeCode: { toolName: "Bash" } };
  const call = activityOf({ sessionUpdate: "tool_call", toolCallId: "t", title: "ls", _meta }, true, () => undefined);
  expect(call).toEqual({
    type: "tool_call",
    toolCallId: "t",
    name: "Bash",
    title: "ls",
  });
});

test("words to another agent are logged whole, once the call is done", () => {
  const name = "mcp__meatspace__report";
  const _meta = { claudeCode: { toolName: name } };
  const rawInput = { text: "a".repeat(5000) };
  const shown = () => ({ toolCallId: "t", title: name, rawInput });
  const done = { sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed", _meta } as const;
  expect(activityOf(done, true, shown)).toMatchObject({ input: JSON.stringify(rawInput) });
});
