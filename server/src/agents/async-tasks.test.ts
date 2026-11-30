import { expect, test } from "vitest";
import { backgroundTaskOf, turnChange } from "./async-tasks";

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
