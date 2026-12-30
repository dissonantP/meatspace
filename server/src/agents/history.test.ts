import { ACTIVITY_VERSION, type ActivityEvent, type ActivityPayload } from "@meatspace/shared";
import { expect, test } from "vitest";
import { chatFromLog, interruptsFromLog, lastTurnFromLog, repliesFromLog, updateStands } from "./history";

const log = (...payloads: ActivityPayload[]): ActivityEvent[] =>
  payloads.map((p, i) => ({ v: ACTIVITY_VERSION, sessionId: "s", seq: i + 1, pos: i + 1, ts: "", ...p }));

test("a logged session reads back as its chat: prompts, replies, thoughts and tool calls with their updates", () => {
  const chat = chatFromLog(
    log(
      { type: "session_created", cwd: "/w" } as ActivityPayload,
      { type: "prompt", text: "list files" },
      { type: "message", role: "thought", text: "I'll look" },
      { type: "tool_call", toolCallId: "t1", title: "ls", kind: "execute", status: "pending", input: '{"cmd":"ls"}' },
      {
        type: "tool_call",
        toolCallId: "t1",
        status: "completed",
        output: '[{"type":"content","content":{"type":"text","text":"a b"}}]',
      },
      { type: "tool_call", toolCallId: "t2", title: "cat", status: "failed", output: "no such file" },
      { type: "message", role: "agent", text: "a and b" },
      { type: "turn_end", stopReason: "end_turn" },
      { type: "error", message: "turn stopped: max_tokens" },
    ),
  );
  expect(chat).toEqual([
    { kind: "message", role: "user", content: [{ type: "text", text: "list files" }] },
    { kind: "message", role: "thought", content: [{ type: "text", text: "I'll look" }] },
    {
      kind: "tool_call",
      toolCall: {
        toolCallId: "t1",
        title: "ls",
        kind: "execute",
        status: "completed",
        rawInput: { cmd: "ls" },
        content: [{ type: "content", content: { type: "text", text: "a b" } }],
      },
    },
    {
      kind: "tool_call",
      toolCall: {
        toolCallId: "t2",
        title: "cat",
        status: "failed",
        content: [{ type: "content", content: { type: "text", text: "no such file" } }],
      },
    },
    { kind: "message", role: "agent", reply: true, whole: true, content: [{ type: "text", text: "a and b" }] },
    { kind: "error", message: "turn stopped: max_tokens" },
  ]);
});

test("requests show with their answers, and ones never answered as cancelled", () => {
  const schema = { type: "object", properties: { pick: { type: "string", enum: ["red"] } } };
  const chat = chatFromLog(
    log(
      {
        type: "permission_request",
        requestId: "p1",
        toolCallId: "t1",
        title: "rm",
        options: [{ optionId: "ok", name: "Allow" }],
      },
      { type: "permission_answer", requestId: "p1", optionId: "ok" },
      { type: "question_request", requestId: "q1", message: "Which?", requestedSchema: schema },
      { type: "question_answer", requestId: "q1", action: "accept", content: '{"pick":"red"}' },
      { type: "question_request", requestId: "q2", message: "Cut short?" },
      { type: "question_answer", requestId: "q2", action: "accept", content: '{"pick":"lo…' },
      { type: "question_request", requestId: "q3", message: "Left hanging?" },
    ),
  );
  expect(chat.map((i) => ("outcome" in i ? i.outcome : undefined))).toEqual([
    { outcome: "selected", optionId: "ok" },
    { action: "accept", content: { pick: "red" } },
    { action: "accept", content: { answer: '{"pick":"lo…' } },
    { action: "cancel" },
  ]);
  // Only the one never answered was cut off by a restart.
  expect(chat.map((i) => "lost" in i && i.lost)).toEqual([false, false, false, true]);
  expect(chat[0]).toMatchObject({
    toolCall: { toolCallId: "t1", title: "rm" },
    options: [{ optionId: "ok", name: "Allow" }],
  });
  // A question shows its form as asked; one logged without it (before 105), an empty one.
  expect(chat[1]).toMatchObject({ requestedSchema: schema });
  expect(chat[2]).toMatchObject({ requestedSchema: { type: "object", properties: {} } });
});

test("a logged tool call keeps the agent's name for its tool", () => {
  const chat = chatFromLog(
    log(
      { type: "tool_call", toolCallId: "t", name: "Read", title: "Read a.md", status: "pending" },
      { type: "tool_call", toolCallId: "t", status: "completed" },
    ),
  );
  expect(chat).toEqual([
    { kind: "tool_call", name: "Read", toolCall: { toolCallId: "t", title: "Read a.md", status: "completed" } },
  ]);
});

test("turns that didn't end normally are told apart: a stop, or no end logged (a restart)", () => {
  expect(
    interruptsFromLog(
      log(
        { type: "prompt", text: "a" },
        { type: "turn_end", stopReason: "end_turn" },
        { type: "prompt", text: "b" },
        { type: "turn_end", stopReason: "cancelled" },
        { type: "prompt", text: "c" },
        { type: "prompt", text: "d" },
      ),
    ),
  ).toEqual(["Stopped", "Cut off by a Meatspace restart", "Cut off by a Meatspace restart"]);
});

test("a turn that failed isn't one a restart cut off", () => {
  const failed: ActivityPayload[] = [{ type: "prompt", text: "a" }, { type: "turn_over" }];
  expect(interruptsFromLog(log(...failed, { type: "prompt", text: "b" }))).toEqual(["Cut off by a Meatspace restart"]);
  expect(interruptsFromLog(log(...failed))).toEqual([]);
  // The server's stop killed the agent, which failed the turn.
  expect(
    interruptsFromLog(log({ type: "prompt", text: "a" }, { type: "server_stopping" }, { type: "turn_over" })),
  ).toEqual(["Cut off by a Meatspace restart"]);
});

test("a steering prompt reads back marked, and isn't a turn of its own", () => {
  const events = log(
    { type: "prompt", text: "start" },
    { type: "prompt", text: "change course", steering: true },
    { type: "message", role: "agent", text: "ok" },
    { type: "turn_end", stopReason: "end_turn" },
  );
  expect(chatFromLog(events)).toContainEqual({
    kind: "message",
    role: "user",
    content: [{ type: "text", text: "change course" }],
    steering: true,
  });
  // No "cut off by a restart" for the first prompt, which a plain second one would have meant.
  expect(interruptsFromLog(events)).toEqual([]);
});

test("each turn's last text is marked as its reply, once the turn is over", () => {
  const say = (text: string): ActivityPayload => ({ type: "message", role: "agent", text });
  const end: ActivityPayload = { type: "turn_end", stopReason: "end_turn" };
  const prompt: ActivityPayload = { type: "prompt", text: "hi" };
  const replies = (...payloads: ActivityPayload[]) => [...repliesFromLog(log(...payloads)).keys()];
  expect(replies(prompt, say("Looking."), say("<nothing-new/> Same."), end)).toEqual(["<nothing-new/> Same."]);
  // A turn Claude Code starts itself leaves the reply before it as one.
  expect(replies(prompt, say("First."), end, say("Second."), end)).toEqual(["First.", "Second."]);
  // Turns of the agent's own that end without a `turn_end`: a hook-only one, and one after background work.
  const task = (state: string) =>
    ({ type: "background_task", taskId: "t", taskType: "turn", state }) as ActivityPayload;
  expect(replies(say("One."), { type: "turn_over" }, say("Two."), { type: "turn_over" })).toEqual(["One.", "Two."]);
  expect(replies(task("running"), say("Back."), task("completed"))).toEqual(["Back."]);
  // A message that's only a marker isn't the reply.
  expect(replies(prompt, say("Done."), say("<needs-nothing/>"), end)).toEqual(["Done."]);
  // Cut off, then asked again.
  expect(replies(prompt, say("Half."), prompt, say("Still going."))).toEqual(["Half."]);
  expect(replies(prompt, say("Bye."), { type: "session_crashed", reason: "boom" })).toEqual(["Bye."]);
});

test("a reply is whole only if it closed a turn that ended normally, with something to say", () => {
  const say = (text: string): ActivityPayload => ({ type: "message", role: "agent", text });
  const end = (stopReason = "end_turn"): ActivityPayload => ({ type: "turn_end", stopReason });
  const prompt: ActivityPayload = { type: "prompt", text: "hi" };
  const tool: ActivityPayload = { type: "tool_call", toolCallId: "t", title: "ls" };
  const whole = (...payloads: ActivityPayload[]) =>
    [...repliesFromLog(log(prompt, ...payloads))].filter(([, is]) => is).map(([text]) => text);
  expect(whole(say("Done."), end())).toEqual(["Done."]);
  expect(whole(say("Half"), end("cancelled"))).toEqual([]);
  expect(whole(say("Half"), end("max_tokens"))).toEqual([]);
  expect(whole(say("Half"), { type: "session_crashed", reason: "boom" })).toEqual([]);
  expect(whole(say("Half"), prompt)).toEqual([]);
  // A remark along the way, then nothing to say.
  expect(whole(say("Looking."), tool, say("<nothing-new/>"), end())).toEqual([]);
  expect(whole(say("Looking."), tool, end())).toEqual([]);
  expect(whole(say("<nothing-new/> Noted."), end())).toEqual([]);
  expect(whole(say("<nothing-new/> Still waiting on you.<needs-you/>"), end())).toEqual([]);
  expect(whole(say("<nothing-new/> Did you run it?"), end())).toEqual([]);
  expect(whole(say("Run it."), say("<nothing-new/><needs-you/>"), end())).toEqual([]);
  // What it wrote from a summary of the earlier ones doesn't stand in for them.
  expect(whole({ type: "compacted" }, say("Done."), end())).toEqual([]);
});

test("a reply stands in for earlier ones only after others' turns the user has said nothing since", () => {
  const others: ActivityPayload = { type: "prompt", text: "[Meatspace inbox, entry e1] A report.\n\nx", byAgent: true };
  const yours: ActivityPayload = { type: "prompt", text: "hi", answersUser: true };
  const stands = (...payloads: ActivityPayload[]) => updateStands(log(...payloads));
  expect(stands()).toBe(false);
  expect(stands(others)).toBe(true);
  expect(stands(others, yours)).toBe(false);
  expect(stands(others, { type: "prompt", text: "wait", steering: true, answersUser: true })).toBe(false);
  expect(stands(others, { type: "question_answer", requestId: "q", action: "accept" })).toBe(false);
  expect(stands(others, { type: "compacted" })).toBe(false);
  expect(stands(yours, others, { type: "prompt", text: "steered", steering: true })).toBe(true);
  // A prompt that isn't an inbox entry's, e.g. one resumed after a restart.
  expect(stands(others, { type: "prompt", text: "Go on." })).toBe(false);
});

test("whose turn the last one was, for one that's resumed", () => {
  const prompt = (more: object = {}): ActivityPayload => ({ type: "prompt", text: "hi", ...more });
  const last = (...payloads: ActivityPayload[]) => lastTurnFromLog(log(...payloads));
  expect(last(prompt({ answersUser: true }), prompt({ byAgent: true }))).toEqual({ answersUser: false, byAgent: true });
  expect(last(prompt({ byAgent: true }), prompt({ steering: true, answersUser: true }))).toEqual({
    answersUser: true,
    byAgent: true,
  });
});
