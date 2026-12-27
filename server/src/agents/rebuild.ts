import type { ActivityEvent } from "@meatspace/shared";
import { BackgroundWork } from "./background";
import { lastTurnFromLog } from "./history";
import { TurnTracker } from "./turn";

/**
 * The turn and the background work a session's log leaves it in. Not in the log: that Stop was pressed in a prompt's
 * turn, and work that's only been streamed so far in one of the agent's own.
 */
export function rebuild(events: readonly ActivityEvent[]): { turn: TurnTracker; work: BackgroundWork } {
  const turn = new TurnTracker();
  let work = new BackgroundWork();
  for (const [i, e] of events.entries()) {
    switch (e.type) {
      case "session_created":
      case "session_loaded":
      case "session_woken":
      case "session_slept":
      case "session_crashed":
      case "session_ended":
      case "server_stopping":
        turn.end();
        work = new BackgroundWork();
        break;
      case "prompt":
        if (e.steering) turn.steered(!!e.answersUser);
        else
          turn.startPrompted(
            { fromUser: !!e.fromUser, update: !!e.update, fast: !!e.fast },
            { answersUser: !!e.answersUser, byAgent: !!e.byAgent },
          );
        break;
      case "turn_retry":
        turn.startPrompted(
          { fromUser: e.fromUser, update: e.update, fast: false },
          lastTurnFromLog(events.slice(0, i)),
        );
        break;
      case "own_turn":
        turn.hookRan();
        break;
      case "turn_end":
      case "turn_over":
        turn.end();
        break;
      case "background_task":
        if (e.taskType === "turn") turn.startOwn(e.taskId);
        else if (turn.own?.taskId === e.taskId) turn.end();
        else work.apply(e);
        break;
      case "permission_request":
      case "question_request":
      case "needs_you":
        turn.asks();
        break;
      case "message":
        if (turn.own) turn.own.worked = true;
        break;
      case "tool_call":
        if (turn.own) turn.own.worked = true;
        work.noteCall(e);
        break;
    }
  }
  return { turn, work };
}
