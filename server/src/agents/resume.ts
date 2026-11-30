import type { ActivityEvent } from "@meatspace/shared";
import { turnCutOffByRestart } from "./history";

export const RESUME_PROMPT =
  "Your turn was cut off by a Meatspace restart. Continue where you left off; if you had already finished, just say so briefly.";

/** Background work (a command run in the background, a Monitor, a wakeup) that a restart killed. */
export type LostTask = { taskId: string; taskType?: string; description?: string };

/** The tasks the log shows started and not ended; a sleep, crash or end of the session killed them earlier. */
export function lostTasks(events: readonly ActivityEvent[]): LostTask[] {
  const open = new Map<string, LostTask>();
  for (const e of events) {
    if (e.type === "background_task") {
      if (e.state === "running") {
        open.set(e.taskId, { taskId: e.taskId, taskType: e.taskType, description: e.description });
      } else open.delete(e.taskId);
    } else if (e.type === "session_slept" || e.type === "session_crashed" || e.type === "session_ended") open.clear();
  }
  return [...open.values()];
}

/** What the resumed agent is told: its turn was cut off, and/or which background work was lost. */
export function resumePrompt(cutOff: boolean, tasks: readonly LostTask[]): string {
  const lines = tasks.map((t) => `- ${[t.taskType, t.description].filter(Boolean).join(": ") || t.taskId}`);
  const lost = tasks.length
    ? `A Meatspace restart killed your background work (it will not finish or report back):\n${lines.join("\n")}\nStart again whatever of it you still need.`
    : "";
  return [cutOff ? RESUME_PROMPT : "", lost].filter(Boolean).join("\n\n");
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
