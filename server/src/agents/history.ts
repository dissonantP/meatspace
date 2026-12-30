import type * as acp from "@agentclientprotocol/sdk";
import {
  type ActivityEvent,
  type ChatItem,
  inboxEntryOf,
  type QuestionAnswer,
  splitBriefings,
  withoutMarkers,
} from "@meatspace/shared";

import { CUT_OFF_BY_RESTART, STOPPED, wholeReplyOf } from "./session";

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
  // Where the running turn began, to mark its last text once it's over, as LiveSession does.
  let turnFrom = 0;
  /** `ended`: the turn ended normally, so its closing reply may be whole. */
  const newTurn = (ended = false) => {
    const closing = ended ? wholeReplyOf(items.slice(turnFrom).map((e) => e.item)) : -1;
    const last = items.findLastIndex(
      (entry, i) =>
        i >= turnFrom &&
        entry.item.kind === "message" &&
        entry.item.role === "agent" &&
        entry.item.content.some((b) => b.type === "text" && withoutMarkers(b.text).trim() !== ""),
    );
    const entry = items[last];
    if (entry?.item.kind === "message")
      entry.item = { ...entry.item, reply: true, ...(closing >= 0 && { whole: true }) };
    turnFrom = items.length;
  };
  let compacted = false;
  for (const e of events) {
    ts = e.ts;
    // Every way a turn begins or ends, as a turn the agent ran by itself logs no `turn_end`.
    if (
      (e.type === "prompt" && !e.steering) ||
      (e.type === "background_task" && e.taskType === "turn") ||
      e.type === "turn_end" ||
      e.type === "turn_over" ||
      e.type === "session_crashed"
    )
      newTurn(e.type === "turn_end" && e.stopReason === "end_turn" && !compacted);
    if (e.type === "compacted") compacted = true;
    else if ((e.type === "prompt" && !e.steering) || e.type === "background_task") compacted = false;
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

/** The texts that were the last of a logged turn, and whether each was whole. */
export const repliesFromLog = (events: readonly ActivityEvent[]): Map<string, boolean> =>
  new Map(
    chatFromLog(events).flatMap((item): [string, boolean][] =>
      item.kind === "message" && item.reply
        ? [[item.content.map((b) => (b.type === "text" ? b.text : "")).join(""), !!item.whole]]
        : [],
    ),
  );

/** Whether the context was compacted since the log's last prompt that started a turn. */
export const compactedInTurn = (events: readonly ActivityEvent[]): boolean =>
  events.findLastIndex((e) => e.type === "compacted") > events.findLastIndex((e) => e.type === "prompt" && !e.steering);

/**
 * Whether a reply to what others send now would stand in for earlier ones (task 547): the last turn prompted was for an
 * inbox entry the user didn't send, the user has said nothing since, and nothing was compacted, so the agent still has
 * what it wrote.
 */
export function updateStands(events: readonly ActivityEvent[]): boolean {
  let stands = false;
  for (const e of events) {
    if (e.type === "prompt" && !e.steering)
      stands = !e.answersUser && inboxEntryOf(splitBriefings(e.text).text) !== undefined;
    else if (
      (e.type === "prompt" && e.answersUser) ||
      (e.type === "question_answer" && e.action === "accept") ||
      e.type === "compacted"
    )
      stands = false;
  }
  return stands;
}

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
