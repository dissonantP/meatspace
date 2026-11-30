import type { ActivityInput } from "../activity/log";

/**
 * Turns Claude Code starts by itself, with no prompt open (a finished background command, a Monitor
 * event, a ScheduleWakeup): the adapter reports each as an `asyncTasks` task of type "turn", which
 * is the only sign that the agent works, since the stop reason of the last prompt was long sent.
 */

/** The `asyncTasks` capability, declared in the client capabilities' `_meta` (the adapter's AIR extension, version 1). */
export const ASYNC_TASKS_CAPABILITY_META = { jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } };

const TERMINAL = new Set(["completed", "failed", "stopped"]);

type TaskUpdate = {
  sessionUpdate: string;
  asyncTaskId?: string;
  taskType?: string;
  description?: string;
  state?: string;
};

/** The activity of an update about a background task, or undefined if it's about anything else. */
export function backgroundTaskOf(update: { sessionUpdate: string }): ActivityInput | undefined {
  const u = update as TaskUpdate;
  if (!u.asyncTaskId) return undefined;
  if (u.sessionUpdate === "async_task_state_update" && TERMINAL.has(String(u.state))) {
    return { type: "background_task", taskId: u.asyncTaskId, state: u.state as "completed" | "failed" | "stopped" };
  }
  // A turn Claude Code starts itself is no background work.
  if (u.sessionUpdate === "async_task_spawned" && u.taskType !== "turn") {
    return {
      type: "background_task",
      taskId: u.asyncTaskId,
      state: "running",
      ...(u.taskType && { taskType: u.taskType }),
      ...(u.description && { description: u.description }),
    };
  }
  return undefined;
}

/** What an update means for the autonomous turn that `open` (its task id, if one runs) tracks. */
export type TurnChange = { type: "start"; taskId: string } | { type: "end"; failed: boolean };

/** The change an update makes to the turns, or undefined if it's about anything else (a background task, say). */
export function turnChange(update: { sessionUpdate: string }, open: string | undefined): TurnChange | undefined {
  const u = update as TaskUpdate;
  if (!u.asyncTaskId) return undefined;
  if (update.sessionUpdate === "async_task_spawned" && u.taskType === "turn") {
    return { type: "start", taskId: u.asyncTaskId };
  }
  if (update.sessionUpdate === "async_task_state_update" && u.asyncTaskId === open && TERMINAL.has(String(u.state))) {
    return { type: "end", failed: u.state === "failed" };
  }
  return undefined;
}
