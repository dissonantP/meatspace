import type { ActivityEvent } from "@meatspace/shared";
import type { EndedTasks } from "./async-tasks";
import { turnCutOffByRestart } from "./history";
import { type LostWork, lostTasks, lostWork } from "./resume";
import { pendingWakeup } from "./wakeups";

type Waiting = {
  host: string;
  /** The session's log when it was cut off. */
  events: readonly ActivityEvent[];
  asking: boolean;
};

/** Whether a session whose agent is gone may have something to go on with, by its log. */
export const wasAtWork = (log: readonly ActivityEvent[]): boolean =>
  turnCutOffByRestart(log) || lostTasks(log).length > 0 || pendingWakeup(log) !== undefined;

const NOTHING: EndedTasks = { ended: [], notified: [] };

/** What starts a turn or ends the session's loading: a cut-off turn from before it is no longer to be resumed. */
const movedOn = (e: ActivityEvent) =>
  (e.type === "prompt" && !e.steering) || e.type === "session_slept" || e.type === "session_ended";

/**
 * Resumes sessions whose agent is gone though it wasn't meant to be: what ran it ended, with a restart of the server, of a
 * machine's client or of a machine. Each is resumed once its machine has said which of its work had ended: only the
 * transcript there knows. That can be long after, so what happened to the session meanwhile counts.
 */
export class ResumeCutOff {
  /** At most one for each session: a later cut-off covers an earlier one. */
  private readonly waiting = new Map<string, Waiting>();

  constructor(
    private readonly opts: {
      log: (id: string) => readonly ActivityEvent[];
      /** Which of the session's tasks ended, by its machine. */
      ended: (id: string, host: string, taskIds: string[]) => Promise<EndedTasks>;
      /** Whether that failed only because the machine is away: it's asked again on `again`. */
      isAway: (e: unknown) => boolean;
      /** Resumes the session, if it's still there and has anything to go on with. */
      resume: (id: string, cutOffTurn: boolean, work: LostWork) => void;
    },
  ) {}

  /** The session was cut off just now. */
  cutOff(id: string, host: string) {
    this.waiting.set(id, { host, events: [...this.opts.log(id)], asking: false });
    void this.ask(id);
  }

  /** The machine came back, or is gone for good. */
  again(host: string) {
    for (const [id, w] of this.waiting) if (w.host === host) void this.ask(id);
  }

  private async ask(id: string) {
    const waiting = this.waiting.get(id);
    if (!waiting || waiting.asking) return;
    const { host, events } = waiting;
    const open = lostTasks(events).map((t) => t.taskId);
    let said = NOTHING;
    waiting.asking = true;
    try {
      if (open.length) said = await this.opts.ended(id, host, open);
    } catch (e) {
      if (this.opts.isAway(e)) return;
      console.error(`background work of ${id} on ${host}: ${(e as Error).message}`);
    } finally {
      waiting.asking = false;
    }
    if (this.waiting.get(id) !== waiting) return;
    this.waiting.delete(id);
    const now = this.opts.log(id);
    const last = events.at(-1)?.seq ?? 0;
    const stillOpen = new Set(lostTasks(now).map((t) => t.taskId));
    const { lost, ended, wakeup } = lostWork(events, said);
    const cutOffTurn = turnCutOffByRestart(events) && !now.some((e) => e.seq > last && movedOn(e));
    this.opts.resume(id, cutOffTurn, {
      lost: lost.filter((t) => stillOpen.has(t.taskId)),
      ended: ended.filter((t) => stillOpen.has(t.taskId)),
      // Not if the agent has set another since, or was told.
      wakeup: now.some((e) => e.seq > last && e.type === "wakeup_set") ? undefined : wakeup,
    });
  }
}
