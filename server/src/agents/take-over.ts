import { type ActivityEvent, markerOf, plainReply } from "@meatspace/shared";
import type { ActivityInput } from "../activity/log";
import { timedChatFromLog } from "./history";
import type { SessionEvent, Snapshot } from "./holder/protocol";
import type { AgentEvent } from "./manager";
import type { LiveSession } from "./session";

/** Whether the log leaves the session loaded and ready in the holder `holder` (or in any): a load that was still going on isn't. */
export function readyIn(log: readonly ActivityEvent[], holder?: string): boolean {
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    switch (e?.type) {
      case "session_ready":
        return holder === undefined || e.holder === holder;
      case "session_created":
      case "session_loaded":
      case "session_woken":
      case "session_slept":
      case "session_crashed":
      case "session_ended":
      case "server_stopping":
        return false;
    }
  }
  return false;
}

/** The turn's end that the log has, if the server ended before everyone had heard of it. */
export function untoldEnd(
  log: readonly ActivityEvent[],
  id: string,
): Extract<AgentEvent, { type: "turn_end" }> | undefined {
  const i = log.findLastIndex((e) => e.type === "turn_telling" || e.type === "turn_told");
  const line = log[i];
  if (line?.type !== "turn_telling") return undefined;
  const { stopReason, fromUser, update, quiet, by, replied } = line;
  const said = replied ? log.slice(0, i).findLast((e) => e.type === "message" && e.role === "agent") : undefined;
  return {
    type: "turn_end",
    id,
    stopReason,
    fromUser,
    update,
    ...(quiet && { quiet }),
    ...(by && { by }),
    ...(said?.type === "message" && { reply: plainReply(said.text), needs: markerOf(said.text) }),
  };
}

/** The number of the last of the holder's events that the log has. */
export const lastLogged = (log: readonly ActivityEvent[], holder: string): number =>
  log.reduce((last, { event }) => (event?.holder === holder ? Math.max(last, event.n) : last), 0);

/** Whether the session's prompt `command` never got to the holder, or its end isn't known here. */
export const neverSent = (command: string, session: Snapshot["sessions"][number], events: readonly SessionEvent[]) =>
  !session.running.includes(command) && !events.some((e) => e.type === "done" && e.command === command);

/** What was sent into a turn, as its log line has it. */
export type SteerSent = Omit<Extract<ActivityInput, { type: "steer_sent" }>, "type">;

/** What was sent into the turn that `log` ends in, whose lines begin at `from`, without it saying whether the agent took it. */
export function openSteers(log: readonly ActivityEvent[], from: number): SteerSent[] {
  const lines = log.slice(from);
  const known = new Set(
    lines.flatMap((e) => (e.type === "steer_refused" || (e.type === "prompt" && e.steering) ? [e.command] : [])),
  );
  return lines.flatMap((e) => {
    if (e.type !== "steer_sent" || known.has(e.command)) return [];
    const { command, text, entry, answersUser, wrote, conversation, about } = e;
    return [
      {
        command,
        text,
        ...(entry && { entry }),
        ...(answersUser && { answersUser, wrote }),
        ...(conversation && { conversation }),
        ...(about && { about }),
      },
    ];
  });
}

/**
 * Shows a session's chat as the server before this one had it, up to what's in the log, and gives the events that
 * aren't: those are still to be handled. The turn that runs begins at the log's line `from`. It's shown from the
 * holder's events, which `show` shows and which have more of it than the log; what the server itself put in the chat
 * comes from the log.
 */
export function showAsLogged(
  live: LiveSession,
  { log, from, holder }: { log: readonly ActivityEvent[]; from: number; holder: string },
  { events, dropped = 0 }: { events: readonly SessionEvent[]; dropped?: number | undefined },
  show: (event: SessionEvent) => void,
): SessionEvent[] {
  const numberOf = ({ event }: ActivityEvent) => (event?.holder === holder ? event.n : undefined);
  let shown = lastLogged(log.slice(0, from), holder);
  let line = from;
  if (dropped > shown) {
    // The log's version goes on until after them; a message's line has the number of its last event.
    shown = log.map(numberOf).find((n) => n !== undefined && n > dropped) ?? lastLogged(log, holder);
    line = Math.max(from, log.findLastIndex((l) => (numberOf(l) ?? shown + 1) <= shown) + 1);
  }
  live.showHistory(timedChatFromLog(log.slice(0, line)));
  const left = events.filter((e) => e.n > shown);
  for (const l of log.slice(line)) {
    const n = numberOf(l);
    if (n === undefined) {
      for (const { item } of timedChatFromLog(ofLine(l, log))) live.resume(() => live.addLogged(item), l.ts);
      continue;
    }
    const upTo = left.findIndex((e) => e.n > n);
    for (const e of left.splice(0, upTo < 0 ? left.length : upTo)) live.resume(() => show(e), l.ts);
  }
  return left;
}

/** The lines that make up what the line `l` puts in the chat. */
function ofLine(l: ActivityEvent, log: readonly ActivityEvent[]): readonly ActivityEvent[] {
  if (l.type === "permission_answer" || l.type === "question_answer") return [];
  if (l.type !== "permission_request" && l.type !== "question_request") return [l];
  return log.filter((e) => "requestId" in e && e.requestId === l.requestId);
}
