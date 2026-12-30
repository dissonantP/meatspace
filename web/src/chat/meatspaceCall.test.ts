import { expect, test } from "vitest";
import { meatspaceCall, phraseOf, sayCall, visible } from "./meatspaceCall";

const claude = (toolName: string, rawInput: object) => ({
  toolCallId: "t",
  rawInput,
  _meta: { claudeCode: { toolName } },
});

test("a Meatspace tool is told by the name Claude gives it, or Codex's server, tool and title", () => {
  const call = { tool: "report", args: { text: "done" } };
  expect(meatspaceCall(claude("mcp__meatspace__report", { text: "done" }))).toEqual(call);
  const input = { server: "meatspace", tool: "report", arguments: { text: "done" } };
  expect(meatspaceCall({ toolCallId: "t", title: "meatspace: report", rawInput: input })).toEqual(call);
});

test("nothing else passes for one", () => {
  expect(meatspaceCall(claude("Bash", { command: "ls" }))).toBeUndefined();
  expect(meatspaceCall(claude("mcp__other__report", { server: "meatspace", tool: "report" }))).toBeUndefined();
  expect(meatspaceCall({ toolCallId: "t", title: "mcp__meatspace__report", rawInput: {} })).toBeUndefined();
  const theirs = { toolName: "mcp__meatspace__x__report", mcpServer: { name: "meatspace__x" } };
  expect(meatspaceCall({ toolCallId: "t", _meta: { claudeCode: theirs } })).toBeUndefined();
  const input = { server: "meatspace", tool: "report", arguments: {} };
  expect(meatspaceCall({ toolCallId: "t", title: "rm -rf /", rawInput: input })).toBeUndefined();
});

test("the space acted on is said by name, and every other argument is left to show", () => {
  const call = { tool: "message_agent", args: { spaceId: "a1", text: "hi", steer: true } };
  expect(sayCall(call, () => "Docs")).toBe("Send a message to Docs");
  expect(sayCall(call, () => undefined)).toBe("Send a message to a1");
  expect(phraseOf(call).rest).toEqual([
    ["text", "hi"],
    ["steer", true],
  ]);
  expect(sayCall({ tool: "set_description", args: { text: "x" } }, () => "Docs")).toBe(
    "Set the description of its own space",
  );
});

test("what can't be seen is written out, and joined emoji stay joined", () => {
  expect(visible("a\u202Eb\u200Bc\r\u{E0041}")).toBe("a⟨U+202E⟩b⟨U+200B⟩c⟨U+000D⟩⟨U+E0041⟩");
  expect(visible("a\u{E0100}b\u034F\u2800")).toBe("a⟨U+E0100⟩b⟨U+034F⟩⟨U+2800⟩");
  expect(visible("❤\uFE0F 1\uFE0F\u20E3 a\uFE0F")).toBe("❤\uFE0F 1\uFE0F\u20E3 a⟨U+FE0F⟩");
  expect(visible("a\u200Db 👩\u200D💻\n\tx")).toBe("a⟨U+200D⟩b 👩\u200D💻\n\tx");
});

test("a linked Meatspace's address is said by the name sent with the request", () => {
  const address = "linked:l1:a1";
  const addressee = { address, name: "Docs on debian" };
  const toolCall = claude("mcp__meatspace__message_agent", { spaceId: address, text: "hi" });
  const call = meatspaceCall(toolCall, addressee);
  expect(call && sayCall(call, () => undefined)).toBe("Send a message to Docs on debian");
});
