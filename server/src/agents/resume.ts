import { type ActivityEvent, LOCAL_HOST } from "@meatspace/shared";
import type { EndedTasks } from "./async-tasks";
import { turnCutOffByRestart } from "./history";
import { type AgentEvent, ConflictError, HostError } from "./manager";
import { pendingWakeup } from "./wakeups";

export const RESUME_PROMPT =
  "Your turn was cut off by a Meatspace restart. Continue where you left off; if you had already finished, just say so briefly.";

/** Background work (a command run in the background, a Monitor, a wakeup) that a restart killed. */
export type LostTask = { taskId: string; taskType?: string; description?: string };

/**
 * Whether a restart killed a shell or Monitor the adapter reported `stopped`: it did unless the stop was the user's or
 * Claude Code wrote a notice for it. The adapter also closes a task it just stops seeing in its task list, and that
 * `stopped` is wrong (2026-12-13: 14 s before a deploy's restart, with the shell still running).
 */
export type StopConfirmed = (taskId: string) => boolean;

/**
 * The tasks the log shows started and not ended; a sleep or end of the session killed them earlier. A crash doesn't
 * clear them: systemd's stop kills the agents with the server, so their exit can be logged as a crash before the
 * server's own `server_stopping` mark, and the agent was never told. One that
 * "ended" after the server began to stop was killed by that stop (the agent's own kill notice), so it's lost too.
 */
export function lostTasks(events: readonly ActivityEvent[], stopConfirmed: StopConfirmed = () => false): LostTask[] {
  const open = new Map<string, LostTask>();
  let stopping = false;
  for (const e of events) {
    if (e.type === "server_stopping") stopping = true;
    else if (e.type === "session_loaded" || e.type === "session_created" || e.type === "session_woken")
      stopping = false;
    else if (e.type === "background_task") {
      if (e.state === "running") {
        open.set(e.taskId, { taskId: e.taskId, taskType: e.taskType, description: e.description });
      } else if (!stopping || e.state === "lost") {
        const task = open.get(e.taskId);
        // An unconfirmed `stopped` of a shell or Monitor may be the adapter losing track: the work may still run.
        const doubtful =
          e.state === "stopped" && !e.byUser && task && task.taskType !== "turn" && task.taskType !== "subagent";
        if (!doubtful || stopConfirmed(e.taskId)) open.delete(e.taskId);
      }
    } else if (e.type === "session_slept" || e.type === "session_ended") open.clear();
  }
  return [...open.values()];
}

/** The tasks a restart took, those that had ended before it, and when the agent was to be woken, which it won't be. */
export type LostWork = { lost: LostTask[]; ended: LostTask[]; wakeup?: string | undefined };

/**
 * What a restart took of the background work in the log `events`, given what the transcript says of the tasks
 * `lostTasks` finds there: the `tasks` that are lost, and those whose end was never seen live (a subagent's notice
 * came during a turn, a Monitor expired), which are only to be closed.
 */
export function lostWork(events: readonly ActivityEvent[], { ended, notified }: EndedTasks): LostWork {
  const tasks = lostTasks(events, (id) => notified.includes(id));
  const over = (t: LostTask) => t.taskType !== "turn" && ended.includes(t.taskId);
  return { lost: tasks.filter((t) => !over(t)), ended: tasks.filter(over), wakeup: pendingWakeup(events) };
}

/** What an agent is told whose wakeup was lost, so that it can set it again. */
const lostWakeupText = (at: string) =>
  `A Meatspace restart lost the wakeup you had scheduled for ${at}: it won't come. Schedule it again if you still need it.`;

/** What the resumed agent is told: its turn was cut off, and/or which background work and wakeup were lost. */
export function resumePrompt(cutOffTurn: boolean, allTasks: readonly LostTask[], wakeup?: string): string {
  // A turn Claude Code started by itself (a subagent's report, say) is a cut-off turn too.
  const cutOff = cutOffTurn || allTasks.some((t) => t.taskType === "turn");
  const tasks = allTasks.filter((t) => t.taskType !== "turn");
  const lines = tasks.map((t) => `- ${[t.taskType, t.description].filter(Boolean).join(": ") || t.taskId}`);
  const lost = tasks.length
    ? `A Meatspace restart killed your background work (it will not finish or report back):\n${lines.join("\n")}\nStart again whatever of it you still need.`
    : "";
  return [cutOff ? RESUME_PROMPT : "", lost, wakeup ? lostWakeupText(wakeup) : ""].filter(Boolean).join("\n\n");
}

/** The pause between resumes. */
export const RESUME_GAP_MS = 10_000;

/** The sessions whose last turn a restart cut off, from their logs as the server starts (before anything new is logged). */
export function lostTurns(ids: readonly string[], history: (id: string) => readonly ActivityEvent[]): string[] {
  return ids.filter((id) => turnCutOffByRestart(history(id)));
}

/**
 * Prompts each session with its text, one at a time `gapMs` apart: each wakes an agent process, and
 * memory is tight. A session that can't take the prompt (a turn already started, or it's gone) is skipped.
 */
export async function resumeTurns(
  texts: ReadonlyMap<string, string>,
  prompt: (id: string, text: string) => Promise<void>,
  gapMs: number,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  onError: (id: string, e: unknown) => void = () => {},
): Promise<void> {
  for (const [i, [id, text]] of [...texts].entries()) {
    if (i > 0) await sleep(gapMs);
    await prompt(id, text).catch((e) => onError(id, e));
  }
}

/**
 * A resume prompt whose machine isn't back yet, or couldn't start its agent, waits until it is. One that met a turn
 * already running (one Claude Code started on load) isn't dropped either: it waits for the session's next turn end
 * and goes then; if another turn is running again, it waits again. (A turn that is only a bare notice is ended by the
 * manager, so the wait is short.)
 * Returns the function that takes the failure: it holds the prompt for these two and hands on any other error.
 */
export function resumeAfterTurn(
  agents: {
    on(listener: (e: AgentEvent) => void): () => void;
    get(id: string): { host?: string | undefined } | undefined;
  },
  prompt: (id: string, text: string) => Promise<void>,
  onError: (id: string, e: unknown) => void,
): { defer: (id: string, text: string, e: unknown) => void; waiting: ReadonlyMap<string, string> } {
  const waiting = new Map<string, string>();
  const failed = (id: string, text: string, e: unknown) => {
    const holds = e instanceof ConflictError || e instanceof HostError;
    if (holds) waiting.set(id, text);
    if (!(e instanceof ConflictError)) onError(id, e);
  };
  const again = (id: string) => {
    const text = waiting.get(id);
    if (text === undefined) return;
    waiting.delete(id);
    void prompt(id, text).catch((e) => failed(id, text, e));
  };
  agents.on((e) => {
    if (e.type === "turn_end" || e.type === "ready") again(e.id);
    else if (e.type === "host_up")
      for (const id of [...waiting.keys()]) if ((agents.get(id)?.host ?? LOCAL_HOST) === e.host) again(id);
  });
  return { defer: failed, waiting };
}
