import type { SessionNotification } from "@agentclientprotocol/sdk";
import { z } from "zod";
import type { ActivityInput } from "../activity/log";
import { toolNameOf } from "./toolName";

/**
 * Turns Claude Code starts by itself, with no prompt open (a finished background command, a Monitor
 * event, a ScheduleWakeup): the adapter reports each as an `asyncTasks` task of type "turn", which
 * is the only sign that the agent works, since the stop reason of the last prompt was long sent.
 */

/**
 * The AIR capabilities declared in the client capabilities' `_meta` (the adapter's AIR extension, version 1):
 * `asyncTasks` (see above) and `backgroundSubagents`: a prompt turn ends at its result while background subagents
 * run, so the space is idle meanwhile; their updates go out after the prompt response, into the chat as any update,
 * and their hand-back starts an autonomous turn, an `asyncTasks` task of type "turn" like the others.
 */
export const AIR_CAPABILITIES = ["asyncTasks", "backgroundSubagents"];
export const ASYNC_TASKS_CAPABILITY_META = { jetbrains: { air: { version: 1, capabilities: AIR_CAPABILITIES } } };

/** The `background_task` activity. */
export type BackgroundTask = Extract<ActivityInput, { type: "background_task" }>;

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

/**
 * Background subagents (an Agent call with `run_in_background`). The adapter reports them as no async task and,
 * since Meatspace doesn't declare native subagent sessions, sends nothing about their end: only the Agent call (which
 * completes as soon as the subagent launched, its input in `rawInput`) and, once the subagent finished, a turn Claude
 * Code starts by itself to take its report, described by the notice's summary: `Agent "<description>" finished`.
 * So a subagent is running from its launch until such a turn names it.
 */
export const SUBAGENT_TASK_TYPE = "subagent";

type ToolCallUpdate = {
  sessionUpdate: string;
  toolCallId?: string;
  status?: string | null;
  rawInput?: unknown;
  _meta?: { [key: string]: unknown } | null;
};

/** The activity of an update that launches a background subagent (or reports its launch failed), if it is one. */
export function backgroundSubagentOf(update: { sessionUpdate: string }): BackgroundTask | undefined {
  const u = update as ToolCallUpdate;
  if ((u.sessionUpdate !== "tool_call" && u.sessionUpdate !== "tool_call_update") || !u.toolCallId) return undefined;
  const input = u.rawInput as
    | { run_in_background?: unknown; description?: unknown; prompt?: unknown }
    | null
    | undefined;
  if (input?.run_in_background !== true) return undefined;
  const name = toolNameOf(u);
  if (name ? name !== "Agent" && name !== "Task" : typeof input.prompt !== "string") return undefined;
  if (u.status === "failed") return { type: "background_task", taskId: u.toolCallId, state: "failed" };
  return {
    type: "background_task",
    taskId: u.toolCallId,
    state: "running",
    taskType: SUBAGENT_TASK_TYPE,
    ...(typeof input.description === "string" && { description: input.description }),
  };
}

type OutputUpdate = ToolCallUpdate & { rawOutput?: unknown; content?: unknown; title?: string | null };

const textOf = (v: unknown): string =>
  typeof v === "string"
    ? v
    : Array.isArray(v)
      ? v.map(textOf).join("\n")
      : v && typeof v === "object"
        ? Object.values(v).map(textOf).join("\n")
        : "";

/**
 * Claude Code runs an Agent call in the background by itself (its input often has no `run_in_background`), and
 * resumes one with SendMessage; either way the finished call's result says so and names the agent.
 */
export function backgroundAgentOf(update: {
  sessionUpdate: string;
}): { agentId: string; resumed: boolean } | undefined {
  const u = update as OutputUpdate;
  if ((u.sessionUpdate !== "tool_call" && u.sessionUpdate !== "tool_call_update") || u.status !== "completed") {
    return undefined;
  }
  const text = `${textOf(u.rawOutput)}\n${textOf(u.content)}`;
  const launched = /Async agent launched successfully[\s\S]*?agentId: (\w+)/.exec(text);
  if (launched?.[1]) return { agentId: launched[1], resumed: false };
  const resumed = /"resumedAgentId":\s*"(\w+)"/.exec(text);
  return resumed?.[1] ? { agentId: resumed[1], resumed: true } : undefined;
}

/** The ids of the running subagents (task id to its description) that an update, a turn Claude Code starts, reports as ended. */
export function finishedSubagents(update: { sessionUpdate: string }, running: ReadonlyMap<string, string>): string[] {
  const u = update as TaskUpdate;
  if (u.sessionUpdate !== "async_task_spawned" || u.taskType !== "turn" || !u.description) return [];
  const text = u.description;
  return [...running].filter(([, description]) => description && text.includes(`"${description}"`)).map(([id]) => id);
}

/**
 * The launch call ids of the subagents that the `<task-notification>`s in `text` report as ended. Claude Code writes one
 * whenever a background agent stops, and names the launching call in `<tool-use-id>` (our task id). It reaches us as a
 * turn of its own only if the session is idle; a notification that arrives during a turn is attached to it, so
 * the turn matching above never sees it. Those in the session's transcript are the complete record.
 */
export function endedSubagentIds(text: string): string[] {
  const ids: string[] = [];
  for (const m of text.matchAll(/<task-notification>[\s\S]*?<\/task-notification>/g)) {
    const id = /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(m[0])?.[1];
    if (id && /<status>(completed|failed|killed)<\/status>/.test(m[0])) ids.push(id);
  }
  return ids;
}

/**
 * The ids of the tasks that the `<task-notification>`s in `text` report as ended, as Claude Code wrote them while the
 * session ran. Not the notice it writes on load for work a restart killed (it says the task didn't finish).
 */
export function notifiedTaskIds(text: string): Set<string> {
  const ids = new Set<string>();
  for (const m of text.matchAll(/<task-notification>[\s\S]*?<\/task-notification>/g)) {
    const id = /<task-id>([^<]+)<\/task-id>/.exec(m[0])?.[1];
    if (id && /<status>(completed|failed|killed|stopped)<\/status>/.test(m[0]) && !m[0].includes("didn't finish")) {
      ids.add(id);
    }
  }
  return ids;
}

/**
 * The ids of the shells and Monitors that the `<task-notification>`s in `text` report as ended on their own: finished
 * (`completed`, `failed`), or a Monitor that hit its timeout, whose notice has no status, only an `<event>`
 * "[Monitor expired after 30m ...]". Not a `killed` or `stopped` one: the notice Claude Code writes for work a restart
 * killed looks like that, so those can't tell an end from a loss.
 */
export function endedTaskIds(text: string): Set<string> {
  const ids = new Set<string>();
  for (const m of text.matchAll(/<task-notification>[\s\S]*?<\/task-notification>/g)) {
    const id = /<task-id>([^<]+)<\/task-id>/.exec(m[0])?.[1];
    const ended = /<status>(completed|failed)<\/status>/.test(m[0]) || /<event>\[Monitor expired after /.test(m[0]);
    if (id && ended && !m[0].includes("didn't finish")) ids.add(id);
  }
  return ids;
}

/** What a session's transcript says of some of its background tasks. */
export const EndedTasks = z.object({
  /** Those that ended, by `endedSubagentIds` and `endedTaskIds`. */
  ended: z.array(z.string()),
  /** Those with a notice written while the session ran, by `notifiedTaskIds`. */
  notified: z.array(z.string()),
});
export type EndedTasks = z.infer<typeof EndedTasks>;

export function endedAmong(taskIds: readonly string[], transcript: string): EndedTasks {
  const ended = new Set([...endedSubagentIds(transcript), ...endedTaskIds(transcript)]);
  const notified = notifiedTaskIds(transcript);
  return { ended: taskIds.filter((id) => ended.has(id)), notified: taskIds.filter((id) => notified.has(id)) };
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

/**
 * The SDK checks every `session/update` against its schema, which lists only ACP's own updates, and one that fails
 * (each `async_task_*` the adapter sends) aborts the message's handling, so it never reached us: no background work was
 * ever seen, and a killed Monitor woke nobody. So the stream sends those under another method, which has our own handler.
 */
export const ASYNC_TASK_METHOD = "_meatspace/session_update";

export function routeAsyncTasks<M>(message: M): M {
  const m = message as { method?: unknown; params?: { update?: { sessionUpdate?: unknown } } };
  const kind = m.method === "session/update" ? m.params?.update?.sessionUpdate : undefined;
  // Compaction updates aren't in the schema either (Codex sends them).
  return typeof kind === "string" && (kind.startsWith("async_task_") || kind === "compaction_update")
    ? { ...message, method: ASYNC_TASK_METHOD }
    : message;
}

/** The params of an update sent as ASYNC_TASK_METHOD, checked only for their shape. */
export function sessionNotificationOf(params: unknown): SessionNotification {
  const p = params as { sessionId?: unknown; update?: { sessionUpdate?: unknown } } | null;
  if (typeof p?.sessionId !== "string" || typeof p.update?.sessionUpdate !== "string") {
    throw new Error("a session update needs a sessionId and an update with a sessionUpdate");
  }
  return params as SessionNotification;
}
