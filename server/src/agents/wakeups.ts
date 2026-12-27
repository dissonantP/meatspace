import type { ActivityEvent } from "@meatspace/shared";

/**
 * When the agent is still to have itself woken (as in the log), going by its session's `events`; only its process knows
 * of that, so it's what is lost with it. A restart, a crash or an update alone doesn't clear it: that's when it was lost.
 */
export function pendingWakeup(events: readonly ActivityEvent[]): string | undefined {
  let at: string | undefined;
  for (const e of events) {
    switch (e.type) {
      case "wakeup_set":
        // One set for no later than now takes back the one before.
        at = !e.lost && Date.parse(e.at) > Date.parse(e.ts) ? e.at : undefined;
        break;
      case "session_created":
      case "session_loaded":
      case "session_woken":
      case "session_ended":
        at = undefined;
        break;
      case "session_slept":
        if (!e.update) at = undefined;
        break;
      case "prompt":
      case "own_turn":
      case "turn_end":
      case "turn_over":
      case "background_task":
        // The turn it was for, or one that had the agent look anyway.
        if (at && Date.parse(e.ts) >= Date.parse(at) && (e.type !== "background_task" || e.taskType === "turn"))
          at = undefined;
        break;
    }
  }
  return at;
}
