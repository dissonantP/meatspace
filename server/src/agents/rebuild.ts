import type { ActivityEvent } from "@meatspace/shared";
import { BackgroundWork } from "./background";
import { lastTurnFromLog } from "./history";
import { TurnTracker } from "./turn";

/**
 * The turn and the background work a session's log leaves it in; the turn goes into `turn`, and `from` is where its
 * lines begin, the log's end without one. Not in the log: that Stop was pressed in a prompt's turn, and work that's
 * only been streamed so far in one of the agent's own.
 */
export function rebuild(
  events: readonly ActivityEvent[],
  turn = new TurnTracker(),
): {
  turn: TurnTracker;
  work: BackgroundWork;
  from: number;
  wakesAt: number | undefined;
  wakeSetAt: number | undefined;
} {
  let work = new BackgroundWork();
  let from = events.length;
  let text = "";
  let wakesAt: number | undefined;
  let wakeSetAt: number | undefined;
  for (const [i, e] of events.entries()) {
    const before = turn.current;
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
        wakesAt = undefined;
        wakeSetAt = undefined;
        break;
      case "wakeup_set":
        wakesAt = e.lost ? undefined : Date.parse(e.at);
        wakeSetAt = wakesAt && Date.parse(e.ts);
        break;
      case "prompt":
        if (e.steering) {
          turn.steered(!!e.answersUser);
          break;
        }
        text = e.text;
        turn.startPrompted(
          {
            fromUser: !!e.fromUser,
            update: !!e.update,
            fast: !!e.fast,
            text,
            command: e.command,
            conversation: e.conversation,
          },
          { answersUser: !!e.answersUser, byAgent: !!e.byAgent },
        );
        break;
      case "turn_retry":
        turn.startPrompted(
          { fromUser: e.fromUser, update: e.update, fast: false, text, command: e.command },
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
    if (turn.current && turn.current !== before) from = i;
  }
  return { turn, work, from: turn.current ? from : events.length, wakesAt, wakeSetAt };
}
