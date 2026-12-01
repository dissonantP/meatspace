import type { SessionEvent } from "@meatspace/shared";
import { expect, test } from "vitest";
import { AnswerError, LiveSession, type StreamEvent } from "./session";

const make = () =>
  new LiveSession({ id: "s", cwd: "/x", title: "x", createdAt: new Date().toISOString(), state: "idle" }, () => {});
const text = (t: string) => ({ type: "text" as const, text: t });
const collect = (live: LiveSession, lastEventId?: string) => {
  const events: StreamEvent[] = [];
  live.subscribe((e) => events.push(e), lastEventId);
  return events;
};
const items = (events: StreamEvent[]) =>
  events.map((e) => e.event).filter((e): e is Extract<SessionEvent, { type: "item" }> => e.type === "item");

test("merges chunks of one message, and starts a new one after anything else", () => {
  const live = make();
  live.applyUpdate({ sessionUpdate: "agent_message_chunk", content: text("Hel") });
  live.applyUpdate({ sessionUpdate: "agent_message_chunk", content: text("lo") });
  live.applyUpdate({ sessionUpdate: "tool_call", toolCallId: "t", title: "ls" });
  live.applyUpdate({ sessionUpdate: "agent_message_chunk", content: text("bye") });
  const got = items(collect(live)).map((e) => e.item);
  expect(got).toEqual([
    { kind: "message", role: "agent", content: [text("Hello")] },
    { kind: "tool_call", toolCall: { toolCallId: "t", title: "ls" } },
    { kind: "message", role: "agent", content: [text("bye")] },
  ]);
});

test("applies tool call updates in place, keeping fields they leave out", () => {
  const live = make();
  live.applyUpdate({ sessionUpdate: "tool_call", toolCallId: "t", title: "ls", status: "pending" });
  live.applyUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed", title: null });
  expect(items(collect(live)).map((e) => e.item)).toEqual([
    { kind: "tool_call", toolCall: { toolCallId: "t", title: "ls", status: "completed" } },
  ]);
});

test("a tool call carries the agent's name for its tool through its updates", () => {
  const live = make();
  const _meta = { claudeCode: { toolName: "Read" } };
  live.applyUpdate({ sessionUpdate: "tool_call", toolCallId: "t", title: "Read a.md", _meta });
  live.applyUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed" });
  expect(items(collect(live)).map((e) => e.item.kind === "tool_call" && e.item.name)).toEqual(["Read"]);
});

test("a fresh subscriber gets a reset and everything; a reconnect in the same epoch only what changed", () => {
  const live = make();
  live.applyUpdate({ sessionUpdate: "agent_message_chunk", content: text("a") });
  const first = collect(live);
  expect(first[0]?.event).toEqual({ type: "reset", epoch: live.epoch });
  const lastId = first.at(-1)?.id;

  live.applyUpdate({ sessionUpdate: "agent_message_chunk", content: text("b") });
  const resumed = collect(live, lastId);
  expect(resumed.map((e) => e.event)).toEqual([
    {
      type: "item",
      index: 0,
      history: false,
      at: expect.any(String),
      item: { kind: "message", role: "agent", content: [text("ab")] },
    },
  ]);
  expect(collect(live, "other-epoch:5")[0]?.event.type).toBe("reset");
});

test("items added while replaying are history", async () => {
  const live = make();
  await live.replay(async () => live.applyUpdate({ sessionUpdate: "user_message_chunk", content: text("hi") }));
  live.addUserMessage([text("again")]);
  expect(items(collect(live)).map((e) => e.history)).toEqual([true, false]);
});

test("each turn gets its own plan, in replays too", async () => {
  const live = make();
  const plan = (content: string) =>
    live.applyUpdate({ sessionUpdate: "plan", entries: [{ content, priority: "medium", status: "pending" }] });
  await live.replay(async () => {
    live.applyUpdate({ sessionUpdate: "user_message_chunk", content: text("one") });
    plan("a");
    plan("a2");
    live.applyUpdate({ sessionUpdate: "user_message_chunk", content: text("two") });
    plan("b");
  });
  const plans = items(collect(live)).flatMap((e) => (e.item.kind === "plan" ? [e.item.plan.entries[0]?.content] : []));
  expect(plans).toEqual(["a2", "b"]);
});

test("a permission request waits for an answer, and only accepts its own options", async () => {
  const live = make();
  const answer = live.requestPermission(
    {
      sessionId: "s",
      toolCall: { toolCallId: "t" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    },
    new AbortController().signal,
  );
  const request = items(collect(live)).at(-1)?.item;
  if (request?.kind !== "permission") throw new Error("no permission item");
  expect(live.answerPermission(request.requestId, "other")).toBe(false);
  expect(live.answerPermission(request.requestId, "allow")).toBe(true);
  expect(await answer).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
  expect(live.answerPermission(request.requestId, "allow")).toBe(false);
});

test("cancelling or an aborted request resolves waiting permissions as cancelled", async () => {
  const live = make();
  const request = { sessionId: "s", toolCall: { toolCallId: "t" }, options: [] };
  const cancelled = live.requestPermission(request, new AbortController().signal);
  live.cancelPending();
  expect(await cancelled).toEqual({ outcome: { outcome: "cancelled" } });

  const abort = new AbortController();
  const withdrawn = live.requestPermission(request, abort.signal);
  abort.abort();
  expect(await withdrawn).toEqual({ outcome: { outcome: "cancelled" } });
});

test("chunks with different message ids are separate messages, even when adjacent", () => {
  const live = make();
  const chunk = (messageId: string, t: string) =>
    live.applyUpdate({ sessionUpdate: "user_message_chunk", messageId, content: text(t) });
  chunk("u1", "first ");
  chunk("u1", "prompt");
  chunk("u2", "second");
  expect(items(collect(live)).map((e) => e.item)).toEqual([
    { kind: "message", role: "user", content: [text("first prompt")] },
    { kind: "message", role: "user", content: [text("second")] },
  ]);
});

const form = (sessionId = "s") => ({
  mode: "form" as const,
  sessionId,
  message: "Pick",
  requestedSchema: { type: "object" as const, properties: { n: { type: "integer" as const, minimum: 1 } } },
});

test("a question resolves as cancelled when the agent withdraws it or the session is dropped", async () => {
  const live = make();
  const withdrawn = new AbortController();
  const a = live.askQuestion(form(), withdrawn.signal);
  const b = live.askQuestion(form(), new AbortController().signal);
  withdrawn.abort();
  expect(await a).toEqual({ action: "cancel" });
  live.clear();
  expect(await b).toEqual({ action: "cancel" });
});

test("an answer is checked against the question's schema", async () => {
  const live = make();
  const answered = live.askQuestion(form(), new AbortController().signal);
  const q = items(collect(live)).find((e) => e.item.kind === "question")?.item;
  if (q?.kind !== "question") throw new Error("no question");
  expect(() => live.answerQuestion(q.requestId, { action: "accept", content: { n: 0 } })).toThrow(AnswerError);
  expect(() => live.answerQuestion(q.requestId, { action: "accept", content: { n: "1" } })).toThrow(AnswerError);
  expect(live.answerPermission(q.requestId, "x")).toBe(false);
  expect(live.answerQuestion(q.requestId, { action: "accept", content: { n: 2 } })).toBe(true);
  expect(await answered).toEqual({ action: "accept", content: { n: 2 } });
  expect(live.answerQuestion(q.requestId, { action: "decline" })).toBe(false);
});

test("a question with a schema we can't check is cancelled at once, with an error", async () => {
  const live = make();
  const bad = { ...form(), requestedSchema: { type: "object" as const, properties: { x: { type: "color" } } } };
  expect(await live.askQuestion(bad, new AbortController().signal)).toEqual({ action: "cancel" });
  expect(items(collect(live)).map((e) => e.item.kind)).toEqual(["error"]);
});

test("keeps the latest command list and sends it to new subscribers", () => {
  const live = make();
  live.applyUpdate({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "a", description: "" }] });
  live.applyUpdate({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "b", description: "" }] });
  expect(live.commands.map((c) => c.name)).toEqual(["b"]);
  const events = collect(live).map((e) => e.event);
  expect(events.filter((e) => e.type === "commands")).toEqual([
    { type: "commands", commands: [{ name: "b", description: "" }] },
  ]);
});

test("an agent's regex pattern isn't run on answers", async () => {
  const live = make();
  const evil = {
    ...form(),
    requestedSchema: { type: "object" as const, properties: { s: { type: "string" as const, pattern: "^(a+)+$" } } },
  };
  const answered = live.askQuestion(evil, new AbortController().signal);
  const q = items(collect(live)).find((e) => e.item.kind === "question")?.item;
  if (q?.kind !== "question") throw new Error("no question");
  expect(live.answerQuestion(q.requestId, { action: "accept", content: { s: `${"a".repeat(40)}!` } })).toBe(true);
  expect((await answered).action).toBe("accept");
});

test("an item carries when it first appeared, which later updates keep", () => {
  const live = make();
  live.applyUpdate({ sessionUpdate: "agent_message_chunk", content: text("a") });
  const at = () => collect(live).flatMap((e) => (e.event.type === "item" ? [e.event.at] : []));
  const [first] = at();
  expect(first).toMatch(/^\d{4}-/);
  live.applyUpdate({ sessionUpdate: "agent_message_chunk", content: text("b") });
  expect(at()).toEqual([first]);
});

test("Claude Code's interrupt marker is a note, not a user message; a replay labels it from the log", async () => {
  const live = make();
  const marker = (t: string) => live.applyUpdate({ sessionUpdate: "user_message_chunk", content: text(t) });
  await live.replay(
    async () => {
      marker("[Request interrupted by user for tool use]");
      marker("[Request interrupted by user]");
    },
    [],
    ["Cut off by a Meatspace restart"],
  );
  marker("[Request interrupted by user]");
  const titles = items(collect(live))
    .map((e) => e.item)
    .map((i) => (i.kind === "notice" ? i.notice.title : i.kind));
  expect(titles).toEqual(["Cut off by a Meatspace restart", "Stopped", "Stopped"]);
});

test("a steering message is a user message marked as steering, and the reply after it is a message of its own", () => {
  const live = make();
  live.applyUpdate({ sessionUpdate: "agent_message_chunk", content: text("working") });
  live.addUserMessage([text("change course")], true);
  live.applyUpdate({ sessionUpdate: "agent_message_chunk", content: text("ok") });
  expect(items(collect(live)).map((e) => e.item)).toEqual([
    { kind: "message", role: "agent", content: [text("working")] },
    { kind: "message", role: "user", content: [text("change course")], steering: true },
    { kind: "message", role: "agent", content: [text("ok")] },
  ]);
});
