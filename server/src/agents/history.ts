import type * as acp from "@agentclientprotocol/sdk";
import { type ActivityEvent, type ChatItem, isQuiet, type QuestionAnswer } from "@meatspace/shared";

import { CUT_OFF_BY_RESTART, STOPPED } from "./session";

const text = (t: string): acp.ContentBlock => ({ type: "text", text: t });

/** A logged summary as JSON if it is some, else as the string it is. */
function parse(summary: string): unknown {
  try {
    return JSON.parse(summary);
  } catch {
    return summary;
  }
}

/** A tool's logged output as ACP tool call content: its own content blocks if it was some, else as text. */
function toolContent(output: string): acp.ToolCallContent[] {
  const value = parse(output);
  if (Array.isArray(value) && value.every((c) => c && typeof c === "object" && typeof c.type === "string"))
    return value as acp.ToolCallContent[];
  return [{ type: "content", content: text(typeof value === "string" ? value : output) }];
}

/** A logged answer's content as the record it was, or the summary as one field when it was cut short. */
function answerContent(summary: string | undefined): Extract<QuestionAnswer, { action: "accept" }>["content"] {
  const value = summary === undefined ? {} : parse(summary);
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, string>)
    : { answer: summary ?? "" };
}

/** A request as answered: no longer one the restart cut off. */
const withoutLost = <T extends { lost?: boolean }>({ lost: _, ...rest }: T) => rest;

/**
 * A session's chat rebuilt from its activity log, to show it while it's asleep without loading
 * the agent: prompts, messages, thoughts, tool calls, requests with their answers, and errors.
 * Plans and notices aren't logged, so they're missing until a wake replays the transcript. A
 * request with no logged answer was cut off (the server stopped), so it shows as cancelled, and `lost`.
 */
export const chatFromLog = (events: readonly ActivityEvent[]): ChatItem[] =>
  timedChatFromLog(events).map((t) => t.item);

/** `chatFromLog` with each item's time: when its first event was logged. */
export function timedChatFromLog(events: readonly ActivityEvent[]): { item: ChatItem; at: string }[] {
  const items: { item: ChatItem; at: string }[] = [];
  const at = new Map<string, number>();
  let ts = "";
  const put = (key: string | undefined, item: ChatItem) => {
    const index = key === undefined ? undefined : at.get(key);
    const was = index === undefined ? undefined : items[index];
    if (index !== undefined) items[index] = { item, at: was?.at ?? ts };
    else {
      if (key !== undefined) at.set(key, items.length);
      items.push({ item, at: ts });
    }
  };
  const current = (key: string) => {
    const index = at.get(key);
    return index === undefined ? undefined : items[index]?.item;
  };
  // The turn as LiveSession keeps it: where it began, and whether a flagged reply in it may hide.
  let turn = { from: 0, answersUser: false, asked: false };
  const newTurn = (answersUser = false) => {
    turn = { from: items.length, answersUser, asked: false };
  };
  const unhide = () => {
    for (const entry of items.slice(turn.from))
      if (entry.item.kind === "message" && entry.item.quiet) entry.item = { ...entry.item, quiet: undefined };
  };
  for (const e of events) {
    ts = e.ts;
    if (e.type === "prompt") {
      if (e.steering) turn.answersUser ||= !!e.answersUser;
      else newTurn(e.answersUser);
    } else if (e.type === "background_task" && e.taskType === "turn" && e.state === "running") newTurn();
    else if (e.type === "turn_end") {
      if (e.stopReason !== "end_turn") unhide();
      newTurn();
    } else if (
      // A turn that failed logs why, before it's over.
      e.type === "error" ||
      e.type === "session_crashed" ||
      (e.type === "background_task" && e.taskType === "turn" && e.state === "failed")
    )
      unhide();
    else if (e.type === "permission_request" || e.type === "question_request" || e.type === "needs_you") {
      unhide();
      turn.asked = true;
    }
    switch (e.type) {
      case "prompt":
        put(undefined, {
          kind: "message",
          role: "user",
          content: [text(e.text)],
          ...(e.steering && { steering: true }),
        });
        break;
      case "message":
        put(undefined, {
          kind: "message",
          role: e.role,
          content: [text(e.text)],
          ...(e.role === "agent" && !turn.answersUser && !turn.asked && isQuiet(e.text) && { quiet: true }),
        });
        break;
      case "tool_call": {
        const key = `tool:${e.toolCallId}`;
        const was = current(key);
        const call: acp.ToolCall =
          was?.kind === "tool_call" ? { ...was.toolCall } : { toolCallId: e.toolCallId, title: "" };
        const name = e.name ?? (was?.kind === "tool_call" ? was.name : undefined);
        if (e.title) call.title = e.title;
        if (e.kind) call.kind = e.kind as acp.ToolKind;
        if (e.status) call.status = e.status as acp.ToolCallStatus;
        if (e.input !== undefined) call.rawInput = parse(e.input);
        if (e.output !== undefined) call.content = toolContent(e.output);
        put(key, { kind: "tool_call", toolCall: call, ...(name && { name }) });
        break;
      }
      case "permission_request":
        put(`req:${e.requestId}`, {
          kind: "permission",
          requestId: e.requestId,
          toolCall: { toolCallId: e.toolCallId, ...(e.title ? { title: e.title } : {}) },
          // The log keeps each option's name, not its kind; an answered request only shows the name.
          options: e.options.map((o) => ({ ...o, kind: "allow_once" })),
          outcome: { outcome: "cancelled" },
          lost: true,
        });
        break;
      case "permission_answer": {
        const was = current(`req:${e.requestId}`);
        if (was?.kind === "permission")
          put(`req:${e.requestId}`, {
            ...withoutLost(was),
            outcome: e.optionId ? { outcome: "selected", optionId: e.optionId } : { outcome: "cancelled" },
          });
        break;
      }
      case "question_request":
        put(`req:${e.requestId}`, {
          kind: "question",
          requestId: e.requestId,
          message: e.message,
          ...(e.toolCallId ? { toolCallId: e.toolCallId } : {}),
          requestedSchema: (e.requestedSchema as acp.ElicitationSchema | undefined) ?? {
            type: "object",
            properties: {},
          },
          outcome: { action: "cancel" },
          lost: true,
        });
        break;
      case "question_answer": {
        const was = current(`req:${e.requestId}`);
        if (was?.kind === "question")
          put(`req:${e.requestId}`, {
            ...withoutLost(was),
            outcome:
              e.action === "accept" ? { action: "accept", content: answerContent(e.content) } : { action: e.action },
          });
        break;
      }
      case "error":
        put(undefined, { kind: "error", message: e.message });
        break;
    }
  }
  return items;
}

/**
 * Reads a log's events in order, saying which start or end a turn of one of our prompts. A `turn_over` that ends a turn
 * only its hook told of doesn't: a prompt's turn that a restart cut off before it is still to be resumed. Nor does one
 * while the server is stopping: the stop killed the agent, which failed its turn.
 */
function promptedTurns(): (e: ActivityEvent) => "start" | "end" | undefined {
  let hooked = false;
  let stopping = false;
  return (e) => {
    if (e.type === "server_stopping") stopping = true;
    else if (e.type === "session_loaded" || e.type === "session_created" || e.type === "session_woken")
      stopping = false;
    if ((e.type === "prompt" && !e.steering) || e.type === "turn_retry") {
      hooked = false;
      return "start";
    }
    if (e.type === "own_turn") hooked = true;
    if (e.type === "turn_over" && hooked) hooked = false;
    else if (e.type === "turn_end" || (e.type === "turn_over" && !stopping)) return "end";
    return undefined;
  };
}

/**
 * What cut off each turn that didn't end normally, in order: the user's stop, or a Meatspace restart
 * (a turn with no end logged; one that failed has one). Matches the interrupt markers Claude Code writes into the transcript.
 */
export function interruptsFromLog(events: readonly ActivityEvent[]): string[] {
  const out: string[] = [];
  const read = promptedTurns();
  let open = false;
  for (const e of events) {
    const turn = read(e);
    if (turn === "start") {
      if (open) out.push(CUT_OFF_BY_RESTART);
      open = true;
    } else if (turn === "end") {
      if (open && e.type === "turn_end" && e.stopReason === "cancelled") out.push(STOPPED);
      open = false;
    }
  }
  if (open) out.push(CUT_OFF_BY_RESTART);
  return out;
}

/**
 * Whether the log's last turn never ended (no end, failure, crash or removal logged after its prompt): a restart cut it off.
 * An agent that died while the server was stopping (`server_stopping` logged) was killed by the stop, not crashed.
 */
export function turnCutOffByRestart(events: readonly ActivityEvent[]): boolean {
  const read = promptedTurns();
  let open = false;
  let stopping = false;
  for (const e of events) {
    const turn = read(e);
    if (e.type === "server_stopping") stopping = true;
    else if (e.type === "session_loaded" || e.type === "session_created" || e.type === "session_woken")
      stopping = false;
    else if (turn === "start") open = true;
    else if (turn === "end" || e.type === "session_ended" || (e.type === "session_crashed" && !stopping)) open = false;
  }
  return open;
}

/** For each logged reply that starts with the quiet token, oldest first, whether it's hidden. */
export const hiddenFromLog = (events: readonly ActivityEvent[]): boolean[] =>
  chatFromLog(events).flatMap((item) =>
    item.kind === "message" &&
    item.role === "agent" &&
    isQuiet(item.content.map((b) => (b.type === "text" ? b.text : "")).join(""))
      ? [!!item.quiet]
      : [],
  );

/** Whether the user is owed the reply of the last turn logged, and whether another agent started it. */
export function lastTurnFromLog(events: readonly ActivityEvent[]): { answersUser: boolean; byAgent: boolean } {
  let turn = { answersUser: false, byAgent: false };
  for (const e of events) {
    if (e.type !== "prompt") continue;
    if (e.steering) turn.answersUser ||= !!e.answersUser;
    else turn = { answersUser: !!e.answersUser, byAgent: !!e.byAgent };
  }
  return turn;
}
