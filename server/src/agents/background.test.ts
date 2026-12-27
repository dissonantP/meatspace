import { expect, test } from "vitest";
import { BackgroundWork } from "./background";

const done = (toolName: string, toolCallId: string, rawOutput: string) => ({
  sessionUpdate: "tool_call_update",
  toolCallId,
  status: "completed",
  rawOutput,
  _meta: { claudeCode: { toolName } },
});
const launched = (toolCallId: string) => done("Agent", toolCallId, "Async agent launched successfully.\nagentId: a1");
const resumed = (toolCallId: string, agentId: string) =>
  done("SendMessage", toolCallId, `{"resumedAgentId": "${agentId}"}`);

function take(work: BackgroundWork, update: { sessionUpdate: string }) {
  const changes = work.changesIn(update);
  for (const change of changes) work.apply(change);
  return changes;
}

test("a background agent is work from its launch, named by its call, until its notice", () => {
  const work = new BackgroundWork();
  expect(take(work, { sessionUpdate: "tool_call", toolCallId: "c1", title: "Review it" } as never)).toEqual([]);
  expect(take(work, launched("c1"))).toEqual([
    {
      type: "background_task",
      taskId: "c1",
      state: "running",
      taskType: "subagent",
      description: "Review it",
      agentId: "a1",
    },
  ]);
  expect(work.shown).toEqual({
    background: 1,
    backgroundWork: [{ id: "c1", type: "subagent", description: "Review it" }],
  });
  const text =
    "<task-notification>\n<tool-use-id>c1</tool-use-id>\n<status>completed</status>\n<summary>x</summary>\n</task-notification>";
  const notice = { sessionUpdate: "user_message_chunk", content: { type: "text", text } };
  expect(take(work, notice)).toEqual([{ type: "background_task", taskId: "c1", state: "completed" }]);
  expect(work.shown).toEqual({ background: undefined, backgroundWork: undefined });
  // The launching call's later updates don't start it again.
  expect(take(work, launched("c1"))).toEqual([]);
});

test("an agent whose call says it runs in the background is named by its result, so it can be resumed", () => {
  const work = new BackgroundWork();
  const rawInput = { run_in_background: true, prompt: "review", description: "Review it" };
  take(work, { sessionUpdate: "tool_call", toolCallId: "c1", title: "Review it", rawInput } as never);
  expect(take(work, launched("c1"))).toMatchObject([{ taskId: "c1", state: "running", agentId: "a1" }]);
  expect(take(work, launched("c1"))).toEqual([]);
  expect(work.shown.background).toBe(1);
  work.apply({ type: "background_task", taskId: "c1", state: "completed" });
  expect(take(work, resumed("c2", "a1"))).toMatchObject([{ taskId: "c2", state: "running", description: "Review it" }]);
});

test("a resumed agent is work again, named as it was launched, also when that is only in the log", () => {
  const work = new BackgroundWork();
  // As the log gives them.
  const launch = { type: "background_task", taskId: "c1", taskType: "subagent", description: "Review it" } as const;
  work.apply({ ...launch, state: "running", agentId: "a1" });
  work.apply({ type: "background_task", taskId: "c1", state: "completed" });
  expect(take(work, resumed("c2", "a1"))).toMatchObject([{ taskId: "c2", state: "running", description: "Review it" }]);
  expect(take(work, resumed("c3", "unknown"))).toEqual([]);
});
