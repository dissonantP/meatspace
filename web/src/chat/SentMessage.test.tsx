import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { InboxRow } from "./InboxRow";
import { sentOf } from "./SentMessage";
import type { ToolCallItem } from "./ToolRow";

const call = (name: string | undefined, rawInput: unknown): ToolCallItem => ({
  kind: "tool_call",
  name,
  toolCall: { toolCallId: "1", title: name ?? "", rawInput },
});

test("each sending tool's words are what it sent", () => {
  expect(sentOf(call("mcp__meatspace__message_agent", { spaceId: "a", text: "Hi" }))).toMatchObject({ text: "Hi" });
  expect(sentOf(call("mcp__meatspace__report", { text: "Done" }))).toMatchObject({ text: "Done" });
  expect(sentOf(call("mcp__meatspace__start_worker", { name: "Shed", brief: "Paint" }))).toMatchObject({
    name: "Shed",
    text: "Paint",
  });
  expect(sentOf(call("mcp__meatspace__create_space", { name: "Shed", preamble: "Wait" }))).toMatchObject({
    text: "Wait",
  });
});

test("a Codex call says the server and tool in its input", () => {
  const input = { server: "meatspace", tool: "report", arguments: { text: "Done" } };
  expect(sentOf(call(undefined, input))).toMatchObject({ tool: "report", text: "Done" });
});

test("a space made without a word, another tool and a call whose input isn't in yet send nothing", () => {
  expect(sentOf(call("mcp__meatspace__create_space", { name: "Shed" }))).toBeUndefined();
  expect(sentOf(call("Bash", { text: "Hi" }))).toBeUndefined();
  expect(sentOf(call("mcp__meatspace__report", {}))).toBeUndefined();
});

test("another agent's message is open, a task's prompt isn't", () => {
  const long = "# First\n\nThe second paragraph.";
  expect(renderToStaticMarkup(<InboxRow kind="message" name="Garden" text={long} />)).toContain("second paragraph");
  expect(renderToStaticMarkup(<InboxRow kind="task" name="Daily" text={long} />)).not.toContain("second paragraph");
});
