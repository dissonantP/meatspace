import { expect, test } from "vitest";
import {
  ASYNC_TASKS_CAPABILITY_META,
  backgroundAgentOf,
  backgroundSubagentOf,
  backgroundTaskOf,
  endedSubagentIds,
  endedTaskIds,
  finishedSubagents,
  turnChange,
  wakeupOf,
} from "./async-tasks";
import { BackgroundWork } from "./background";
import { ASYNC_TASK_METHOD, routeAsyncTasks, sessionNotificationOf } from "./holder/unlisted-updates";

const spawned = (asyncTaskId: string, taskType: string, description = "d") => ({
  sessionUpdate: "async_task_spawned",
  asyncTaskId,
  taskType,
  description,
});
const state = (asyncTaskId: string, s: string) => ({ sessionUpdate: "async_task_state_update", asyncTaskId, state: s });

test("a spawned task of type turn starts an autonomous turn; its end is a terminal state of that task only", () => {
  expect(turnChange(spawned("t1", "turn"), undefined)).toEqual({ type: "start", taskId: "t1" });
  expect(turnChange(spawned("b1", "shell"), undefined)).toBeUndefined();
  expect(turnChange(state("t1", "running"), "t1")).toBeUndefined();
  expect(turnChange(state("b1", "completed"), "t1")).toBeUndefined();
  expect(turnChange(state("t1", "completed"), "t1")).toEqual({ type: "end", failed: false });
  expect(turnChange(state("t1", "failed"), "t1")).toEqual({ type: "end", failed: true });
  expect(turnChange({ sessionUpdate: "agent_message_chunk" }, "t1")).toBeUndefined();
});

test("background work is logged when it starts and when it ends, turns are not", () => {
  expect(backgroundTaskOf(spawned("b1", "shell", "sleep 600"))).toEqual({
    type: "background_task",
    taskId: "b1",
    state: "running",
    taskType: "shell",
    description: "sleep 600",
  });
  expect(backgroundTaskOf(spawned("t1", "turn"))).toBeUndefined();
  expect(backgroundTaskOf(state("b1", "stopped"))).toEqual({ type: "background_task", taskId: "b1", state: "stopped" });
  expect(backgroundTaskOf(state("b1", "running"))).toBeUndefined();
});

test("the client declares asyncTasks and backgroundSubagents", () => {
  expect(ASYNC_TASKS_CAPABILITY_META.jetbrains.air).toEqual({
    version: 1,
    capabilities: ["asyncTasks", "backgroundSubagents"],
  });
});

test("async task updates are sent under their own method, other messages as they are", () => {
  const update = {
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "s", update: spawned("m1", "monitor") },
  };
  expect(routeAsyncTasks(update)).toEqual({ ...update, method: ASYNC_TASK_METHOD });
  const chunk = {
    method: "session/update",
    params: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk" } },
  };
  expect(routeAsyncTasks(chunk)).toBe(chunk);
  const request = { id: 1, method: "session/request_permission", params: {} };
  expect(routeAsyncTasks(request)).toBe(request);
});

test("an update sent under that method is accepted by its shape", () => {
  const params = { sessionId: "s", update: spawned("m1", "monitor") };
  expect(sessionNotificationOf(params)).toBe(params);
  expect(() => sessionNotificationOf({ sessionId: "s", update: {} })).toThrow();
  expect(() => sessionNotificationOf(null)).toThrow();
});

const launch = (extra: object = {}) => ({
  sessionUpdate: "tool_call",
  toolCallId: "a1",
  status: "completed",
  rawInput: { description: "Review it", prompt: "p", run_in_background: true },
  _meta: { claudeCode: { toolName: "Agent" } },
  ...extra,
});

test("an Agent call run in the background is a running subagent; other calls are not", () => {
  expect(backgroundSubagentOf(launch())).toEqual({
    type: "background_task",
    taskId: "a1",
    state: "running",
    taskType: "subagent",
    description: "Review it",
  });
  expect(backgroundSubagentOf(launch({ status: "failed" }))).toEqual({
    type: "background_task",
    taskId: "a1",
    state: "failed",
  });
  expect(backgroundSubagentOf(launch({ rawInput: { prompt: "p" } }))).toBeUndefined();
  // A background command is the adapter's own async task.
  expect(
    backgroundSubagentOf(
      launch({
        rawInput: { command: "sleep 9", run_in_background: true },
        _meta: { claudeCode: { toolName: "Bash" } },
      }),
    ),
  ).toBeUndefined();
  expect(backgroundSubagentOf({ sessionUpdate: "agent_message_chunk" })).toBeUndefined();
});

test("a turn Claude Code starts with the report of a subagent ends that subagent only", () => {
  const running = new Map([
    ["a1", "Review it"],
    ["a2", "Other"],
  ]);
  expect(finishedSubagents(spawned("t1", "turn", 'Agent "Review it" finished'), running)).toEqual(["a1"]);
  expect(finishedSubagents(spawned("t1", "turn", "Claude Code started a turn without a prompt."), running)).toEqual([]);
  expect(finishedSubagents(spawned("m1", "monitor", 'Agent "Review it" finished'), running)).toEqual([]);
});

test("an Agent call's result naming the agent it launched in the background, or resumed, is found even without run_in_background", () => {
  const done = (toolName: string, text: string) => ({
    sessionUpdate: "tool_call_update",
    toolCallId: "c1",
    status: "completed",
    _meta: { claudeCode: { toolName } },
    content: [{ type: "content", content: { type: "text", text } }],
  });
  expect(
    backgroundAgentOf(
      done("Agent", "Async agent launched successfully.\nagentId: a6e44 (internal ID)\nThe agent is working"),
    ),
  ).toEqual({
    agentId: "a6e44",
    resumed: false,
  });
  expect(
    backgroundAgentOf(done("SendMessage", '{"success":true,"message":"Resuming agent a7f","resumedAgentId":"a7fc29"}')),
  ).toEqual({
    agentId: "a7fc29",
    resumed: true,
  });
  expect(backgroundAgentOf(done("Agent", "some other output"))).toBeUndefined();
  const running = { ...done("Agent", "Async agent launched successfully.\nagentId: a1"), status: "in_progress" };
  expect(backgroundAgentOf(running)).toBeUndefined();
});

test("a command or a file that has the text of a launch in it starts no background work", () => {
  const work = new BackgroundWork();
  for (const [i, toolName] of ["Bash", "Read", undefined].entries()) {
    const call = { toolCallId: `c${i}`, title: "cat notes", ...(toolName && { _meta: { claudeCode: { toolName } } }) };
    expect(work.changesIn({ ...call, sessionUpdate: "tool_call" })).toEqual([]);
    const rawOutput = `Async agent launched successfully.\nagentId: a1\n"resumedAgentId": "a2"`;
    expect(
      work.changesIn({ ...call, sessionUpdate: "tool_call_update", ...{ status: "completed", rawOutput } }),
    ).toEqual([]);
  }
});

test("subagents are ended by the task id in a task notification, whatever their description", () => {
  const n = (id: string, status: string) =>
    `<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>\n<summary>Agent "x" finished</summary>\n</task-notification>`;
  expect(
    endedSubagentIds(`${n("toolu_1", "completed")} text ${n("toolu_2", "stopped")} ${n("toolu_3", "killed")}`),
  ).toEqual(["toolu_1", "toolu_3"]);
  expect(endedSubagentIds("no notices")).toEqual([]);
});

test("shells and Monitors that ended on their own: finished, or a Monitor's timeout (a notice with no status)", () => {
  const expired = `<task-notification>\n<task-id>b88b</task-id>\n<summary>Monitor event: "watch"</summary>\n<event>[Monitor expired after 30m with no events delivered. Re-arm it.]</event>\n</task-notification>`;
  const event = `<task-notification>\n<task-id>m1</task-id>\n<summary>Monitor event: "watch"</summary>\n<event>line of output</event>\n</task-notification>`;
  const n = (id: string, status: string, summary = "x") =>
    `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`;
  const text = [
    expired,
    event,
    n("c", "completed"),
    n("f", "failed"),
    n("k", "killed"),
    n("s", "stopped", "Background shell command didn't finish before the previous session ended"),
  ].join("\n");
  expect([...endedTaskIds(text)]).toEqual(["b88b", "c", "f"]);
});

test("a wakeup is never further off than Claude Code allows, whatever its agent asks for", () => {
  const wakeup = (rawInput: unknown) =>
    wakeupOf({
      sessionUpdate: "tool_call",
      rawInput,
      _meta: { claudeCode: { toolName: "ScheduleWakeup" } },
    } as never);
  expect(wakeup({ delaySeconds: 90 })).toBe(90_000);
  expect(wakeup({ delaySeconds: 1e13 })).toBe(3_600_000);
  expect(wakeup({ delaySeconds: -5 })).toBe(0);
  expect(wakeup({ delaySeconds: "soon" })).toBeUndefined();
});
