import type * as acp from "@agentclientprotocol/sdk";
import type { SessionEvent } from "@meatspace/shared";
import { expect, test } from "vitest";
import type { RequestAnswer } from "./holder/protocol";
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
  const answer = live.requestPermission({
    sessionId: "s",
    toolCall: { toolCallId: "t" },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
  });
  const request = items(collect(live)).at(-1)?.item;
  if (request?.kind !== "permission") throw new Error("no permission item");
  expect(live.answerPermission(request.requestId, "other")).toBe(false);
  expect(live.answerPermission(request.requestId, "allow")).toBe(true);
  expect(await answer).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
  expect(live.answerPermission(request.requestId, "allow")).toBe(false);
});

test("cancelling resolves waiting permissions as cancelled", async () => {
  const live = make();
  const cancelled = live.requestPermission({ sessionId: "s", toolCall: { toolCallId: "t" }, options: [] });
  live.cancelPending();
  expect(await cancelled).toEqual({ outcome: { outcome: "cancelled" } });
});

test("a question nobody waits for any more is taken back", async () => {
  const live = make();
  const giveUp = new AbortController();
  const ask = () =>
    live.requestPermission({ sessionId: "s", toolCall: { toolCallId: "t" }, options: [] }, giveUp.signal);
  const answer = ask();
  giveUp.abort();
  expect(await answer).toEqual({ outcome: { outcome: "cancelled" } });
  const card = items(collect(live)).at(-1)?.item;
  expect(card).toMatchObject({ kind: "permission", outcome: { outcome: "cancelled" } });
  // Nor is one shown that nobody waits for from the start.
  const shown = items(collect(live)).length;
  expect(await ask()).toEqual({ outcome: { outcome: "cancelled" } });
  expect(items(collect(live))).toHaveLength(shown);
});

test("an agent's request waits until it's settled, and only the first settling counts", () => {
  const live = make();
  const answers: RequestAnswer[] = [];
  const params = {
    sessionId: "s",
    toolCall: { toolCallId: "t" },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" as const }],
  };
  live.showRequest("r", { kind: "permission", params }, (a) => answers.push(a));
  const shown = () => {
    const item = items(collect(live)).at(-1)?.item;
    return item?.kind === "permission" ? item.outcome : "not a permission";
  };
  expect(live.answerPermission("r", "allow")).toBe(true);
  const selected = { outcome: { outcome: "selected" as const, optionId: "allow" } };
  expect(answers).toEqual([selected]);
  expect(shown()).toBeUndefined();
  live.settleRequest("r", selected);
  expect(shown()).toEqual(selected.outcome);
  live.settleRequest("r");
  expect(shown()).toEqual(selected.outcome);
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

/** Shows a question as the agent's; gives the answers it got. */
const ask = (live: LiveSession, requestId: string, params: acp.CreateElicitationRequest) => {
  const answers: RequestAnswer[] = [];
  live.showRequest(requestId, { kind: "question", params }, (a) => answers.push(a));
  return answers;
};

const form = (sessionId = "s") => ({
  mode: "form" as const,
  sessionId,
  message: "Pick",
  requestedSchema: { type: "object" as const, properties: { n: { type: "integer" as const, minimum: 1 } } },
});

test("a question the agent withdraws, or whose session is dropped, shows as cancelled", () => {
  const live = make();
  const a = ask(live, "a", form());
  const b = ask(live, "b", form());
  live.settleRequest("a");
  const outcomes = items(collect(live)).map((e) => e.item.kind === "question" && e.item.outcome);
  expect(outcomes).toEqual([{ action: "cancel" }, undefined]);
  live.clear();
  // The agent took the first one back itself, so it's told nothing about it.
  expect([a, b]).toEqual([[], [{ action: "cancel" }]]);
});

test("an answer is checked against the question's schema", () => {
  const live = make();
  const answered = ask(live, "q", form());
  const q = items(collect(live)).find((e) => e.item.kind === "question")?.item;
  if (q?.kind !== "question") throw new Error("no question");
  expect(() => live.answerQuestion(q.requestId, { action: "accept", content: { n: 0 } })).toThrow(AnswerError);
  expect(() => live.answerQuestion(q.requestId, { action: "accept", content: { n: "1" } })).toThrow(AnswerError);
  expect(live.answerPermission(q.requestId, "x")).toBe(false);
  expect(live.answerQuestion(q.requestId, { action: "accept", content: { n: 2 } })).toBe(true);
  expect(answered).toEqual([{ action: "accept", content: { n: 2 } }]);
  live.settleRequest("q", answered[0]);
  expect(live.answerQuestion(q.requestId, { action: "decline" })).toBe(false);
});

test("a question with a schema we can't check is cancelled at once, with an error", () => {
  const live = make();
  const bad = { ...form(), requestedSchema: { type: "object" as const, properties: { x: { type: "color" } } } };
  expect(ask(live, "q", bad as acp.CreateElicitationRequest)).toEqual([{ action: "cancel" }]);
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

test("an agent's regex pattern isn't run on answers", () => {
  const live = make();
  const evil = {
    ...form(),
    requestedSchema: { type: "object" as const, properties: { s: { type: "string" as const, pattern: "^(a+)+$" } } },
  };
  const answered = ask(live, "q", evil);
  const q = items(collect(live)).find((e) => e.item.kind === "question")?.item;
  if (q?.kind !== "question") throw new Error("no question");
  expect(live.answerQuestion(q.requestId, { action: "accept", content: { s: `${"a".repeat(40)}!` } })).toBe(true);
  expect(answered).toMatchObject([{ action: "accept" }]);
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

test("a turn's closing reply is whole if it ended normally, and bare markers change nothing", () => {
  const live = make();
  const say = (t: string) => live.applyUpdate({ sessionUpdate: "agent_message_chunk", content: text(t) });
  const who = { answersUser: false, byAgent: true, asked: false };
  const whole = () => items(collect(live)).map((e) => e.item.kind === "message" && !!e.item.whole);
  live.addUserMessage([text("one")]);
  say("Done.");
  live.endTurn("end_turn", who, true);
  live.addUserMessage([text("two")]);
  say("Half");
  live.endTurn("cancelled", who, false);
  expect(whole()).toEqual([false, true, false, false]);
  live.addUserMessage([text("three")]);
  say("<nothing-new/>\n\n<needs-you/>");
  expect(live.endTurn("end_turn", who, true)).toEqual({ by: "agent", reply: "", quiet: true });
});
