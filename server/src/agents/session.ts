import { randomUUID } from "node:crypto";
import type * as acp from "@agentclientprotocol/sdk";
import type { AgentSession, ChatItem, QuestionAnswer, SessionEvent } from "@meatspace/shared";
import { isQuiet, mayBeQuiet, withoutQuietToken } from "@meatspace/shared";
import { type ZodType, z } from "zod";
import { type ActivityInput, summarize } from "../activity/log";
import { toolNameOf } from "./toolName";

/** A server-sent event: `id` is `<epoch>:<seq>`. */
export type StreamEvent = { id: string; event: SessionEvent };
export type Listener = (e: StreamEvent) => void;

type Entry = { seq: number; history: boolean; item: ChatItem; at?: string };
type MessageRole = "user" | "agent" | "thought";
/** A request the agent is waiting on the user for. */
type PendingItem = Extract<ChatItem, { kind: "permission" | "question" }>;
/**
 * A waiting request: where its item is, how to settle it, and (for a question) its answer check.
 * `settle` takes any kind's outcome; answerPermission and answerQuestion check the item's kind first.
 */
type Pending = {
  index: number;
  /** When it was asked. */
  since: string;
  check?: ZodType;
  cancel: () => void;
  settle: (outcome: NonNullable<PendingItem["outcome"]>) => void;
};

/** An answer that doesn't fit the question's schema. */
/** The marker Claude Code writes into a transcript when a turn is cut off. */
const INTERRUPT_MARKER = /^\[Request interrupted by user( for tool use)?\]$/;
export const STOPPED = "Stopped";
export const CUT_OFF_BY_RESTART = "Cut off by a Meatspace restart";

/**
 * How a turn ended. `quiet`: on a flagged reply that nothing needed the user to see. `by`: who started it, the user
 * (also if they wrote into it) or another agent; neither for one that Meatspace, a schedule or the agent itself did.
 * `reply`: its last message, if it wrote any.
 */
export type TurnEnd = { quiet?: true; by?: "user" | "agent"; reply?: string };

export class AnswerError extends Error {}

/**
 * A session as loaded (each load, or reload after sleeping, is an epoch): its chat as items, built from ACP updates, the requests
 * (permissions and questions) waiting for an answer, its slash commands, and the browsers
 * watching it. Every change gets the next
 * sequence number, so a browser that reconnects in the same epoch only gets what changed.
 */
export class LiveSession {
  private currentEpoch = randomUUID();
  /** While true, items are marked as replayed history. */
  private replaying = false;
  /** While replaying: the answered requests to show after each tool call, by its id (see replay). */
  private replayRequests = new Map<string, ChatItem[]>();
  /** The labels for the interrupt markers a replay meets, in order. */
  private replayInterrupts: string[] = [];
  private seq = 0;
  private readonly entries: Entry[] = [];
  private readonly listeners = new Set<Listener>();
  private readonly toolCalls = new Map<string, number>();
  private readonly pending = new Map<string, Pending>();
  /**
   * The message that chunks of `role` with the same ACP `messageId` are appended to, until
   * anything else is added. Agents that send no ids get adjacent chunks merged.
   */
  /** The task of the turn Claude Code started by itself, while it runs (see ./autonomous.ts). */
  autonomousTask?: string;
  /** Whether the turn in `autonomousTask` has shown any work (an update that isn't about the task itself). */
  autonomousWorked = false;
  /** The running turn: where its items begin, whether the user is owed its reply, whether another agent started it, and whether it asked anything. */
  private turn = { from: 0, answersUser: false, byAgent: false, asked: false };
  private openMessage?: { role: MessageRole; index: number; messageId?: string | null };
  private planIndex?: number;
  private sessionEntry: { seq: number; session: AgentSession };
  /**
   * While held (see hold), the chat as it was when the hold began, which a watcher arriving then
   * is sent; watchers are sent nothing else until release.
   */
  private held?: StreamEvent[];
  private commandsEntry: { seq: number; commands: acp.AvailableCommand[] } = { seq: 0, commands: [] };

  /** `record` gets the activity this class sees: errors, and requests with their answers. */
  constructor(
    session: AgentSession,
    private readonly record: (input: ActivityInput) => void,
  ) {
    this.sessionEntry = { seq: ++this.seq, session };
  }

  get epoch(): string {
    return this.currentEpoch;
  }

  /** Whether the agent is waiting on an answer to a permission request or question. */
  get hasPending(): boolean {
    return this.pending.size > 0;
  }

  /** Whether a load is replaying the transcript (its updates are history, not new activity). */
  get isReplaying(): boolean {
    return this.replaying;
  }

  get session(): AgentSession {
    return this.sessionEntry.session;
  }

  /** The slash commands the agent last reported. */
  get commands(): acp.AvailableCommand[] {
    return this.commandsEntry.commands;
  }

  private inHookTurn = false;
  /** A turn Claude Code started by itself is under way (its UserPromptSubmit hook said so); shown as `ownTurn`. */
  get hookTurn() {
    return this.inHookTurn;
  }
  set hookTurn(on: boolean) {
    if (on === this.inHookTurn) return;
    this.inHookTurn = on;
    this.setSession({ ...this.session, ownTurn: on || undefined });
  }

  /** Sets the session as shown; `waiting` always follows whether a request waits on an answer. */
  setSession({ waiting: _, ...rest }: AgentSession) {
    const waiting = this.waitingOn();
    const session = waiting ? { ...rest, waiting } : rest;
    this.sessionEntry = { seq: ++this.seq, session };
    this.emit(this.sessionEntry.seq, { type: "session", session });
  }

  /**
   * Holds back the watchers' updates until `release`, which sends them the whole chat as it is then.
   * A watcher arriving during the hold is sent the chat as it was when the hold began. A load does
   * this, so its steps (clearing the chat shown from the log, replaying the transcript, putting the
   * recorded mode back) show as one change, never as an empty chat.
   */
  hold() {
    if (this.held) return;
    const shown: StreamEvent[] = [];
    this.sendAll((e) => shown.push(e));
    this.held = shown;
  }

  release() {
    if (!this.held) return;
    this.held = undefined;
    for (const listener of this.listeners) this.sendAll(listener);
  }

  /**
   * Adds a listener and sends it what it's missing since `lastEventId`: the changes since then
   * in this epoch, or a reset and everything if it's from another epoch (or none).
   */
  subscribe(listener: Listener, lastEventId?: string): () => void {
    const [epoch, seqText] = (lastEventId ?? "").split(":");
    const since = epoch === this.epoch ? Number(seqText) : Number.NaN;
    if (this.held) for (const e of this.held) listener(e);
    else this.sendAll(listener, since);
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Sends a listener what it's missing since `since` in this epoch, or (NaN) a reset and everything. */
  private sendAll(listener: Listener, since = Number.NaN) {
    const backlog: { seq: number; event: SessionEvent }[] = [];
    if (Number.isNaN(since)) listener(this.event(0, { type: "reset", epoch: this.epoch }));
    const after = Number.isNaN(since) ? 0 : since;
    this.entries.forEach((e, index) => {
      if (e.seq > after)
        backlog.push({
          seq: e.seq,
          event: { type: "item", index, history: e.history, item: e.item, ...(e.at && { at: e.at }) },
        });
    });
    if (this.sessionEntry.seq > after)
      backlog.push({ seq: this.sessionEntry.seq, event: { type: "session", session: this.session } });
    if (this.commandsEntry.seq > after)
      backlog.push({ seq: this.commandsEntry.seq, event: { type: "commands", commands: this.commands } });
    // A whole chat goes items first and its session last, which tells the browser it's complete.
    if (!Number.isNaN(since)) backlog.sort((a, b) => a.seq - b.seq);
    else backlog.sort((a, b) => Number(a.event.type !== "item") - Number(b.event.type !== "item"));
    for (const b of backlog) listener(this.event(b.seq, b.event));
  }

  /** The text of the last agent message in the chat, or undefined if there's none. */
  lastAgentText(): string | undefined {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const item = this.entries[i]?.item;
      if (item?.kind === "message" && item.role === "agent")
        return withoutQuietToken(item.content.map((b) => (b.type === "text" ? b.text : `[${b.type}]`)).join(""));
    }
    return undefined;
  }

  /** The title a tool call shows, if it's in the chat. */
  toolTitle(toolCallId: string): string | undefined {
    const index = this.toolCalls.get(toolCallId);
    const item = index === undefined ? undefined : this.entries[index]?.item;
    return item?.kind === "tool_call" ? item.toolCall.title : undefined;
  }

  /** Applies one ACP session update. Ones the chat doesn't show (modes, usage) are ignored here; the manager handles usage. */
  applyUpdate(update: acp.SessionUpdate) {
    // Not in ACP's schema yet; only Codex sends it.
    const { sessionUpdate: kind, status } = update as { sessionUpdate: string; status?: string };
    if (kind === "compaction_update") {
      if (status === "completed") this.put({ kind: "notice", notice: { severity: "info", title: "Compacted" } });
      return;
    }
    switch (update.sessionUpdate) {
      case "user_message_chunk":
        // Claude Code's own marker for a cut-off turn isn't something the user said.
        if (update.content.type === "text" && INTERRUPT_MARKER.test(update.content.text.trim())) {
          this.openMessage = undefined;
          this.put({
            kind: "notice",
            notice: { severity: "info", title: (this.replaying && this.replayInterrupts.shift()) || STOPPED },
          });
          return;
        }
        return this.appendChunk("user", update);
      case "agent_message_chunk":
        return this.appendChunk("agent", update);
      case "agent_thought_chunk":
        return this.appendChunk("thought", update);
      case "tool_call": {
        const { sessionUpdate: _, ...toolCall } = update;
        const index = this.toolCalls.get(toolCall.toolCallId);
        const name = toolNameOf(toolCall);
        this.toolCalls.set(
          toolCall.toolCallId,
          this.put({ kind: "tool_call", toolCall, ...(name && { name }) }, index),
        );
        if (index === undefined && this.replaying)
          for (const request of this.replayRequests.get(toolCall.toolCallId) ?? []) this.put(request);
        return;
      }
      case "tool_call_update": {
        const index = this.toolCalls.get(update.toolCallId);
        const current = index === undefined ? undefined : this.entries[index]?.item;
        if (current?.kind !== "tool_call") return;
        const { sessionUpdate: _, ...changes } = update;
        // Fields the update leaves out (or sends as null) keep their value.
        const set = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== null && v !== undefined));
        this.put({ ...current, toolCall: { ...current.toolCall, ...set } }, index);
        return;
      }
      case "plan": {
        const { sessionUpdate: _, ...plan } = update;
        this.planIndex = this.put({ kind: "plan", plan }, this.planIndex);
        return;
      }
      case "available_commands_update": {
        this.commandsEntry = { seq: ++this.seq, commands: update.availableCommands };
        this.emit(this.commandsEntry.seq, { type: "commands", commands: update.availableCommands });
        return;
      }
      case "notice": {
        const { sessionUpdate: _, ...notice } = update;
        this.put({ kind: "notice", notice });
        return;
      }
    }
  }

  /**
   * Runs `load`, marking the items it produces as replayed history. The transcript has no
   * permission requests or questions, so `requests` (e.g. from the activity log) go back in
   * after the tool call that asked each; ones with no tool call are left out.
   */
  async replay(
    load: () => Promise<void>,
    requests: readonly ChatItem[] = [],
    interrupts: readonly string[] = [],
    hidden: readonly boolean[] = [],
  ) {
    this.replaying = true;
    this.replayRequests = new Map();
    this.replayInterrupts = [...interrupts];
    for (const item of requests) {
      const id =
        item.kind === "permission" ? item.toolCall.toolCallId : item.kind === "question" ? item.toolCallId : undefined;
      if (id) this.replayRequests.set(id, [...(this.replayRequests.get(id) ?? []), item]);
    }
    try {
      await load();
      this.hideReplayed(hidden);
      this.startTurn();
    } finally {
      this.replaying = false;
      this.replayRequests = new Map();
      this.replayInterrupts = [];
    }
  }

  /**
   * The transcript doesn't say who a reply was owed to, so `hidden` (from the log) does, for each reply
   * starting with the token. Matched from the newest, as a compacted transcript lacks the oldest.
   */
  private hideReplayed(hidden: readonly boolean[]) {
    let next = hidden.length - 1;
    for (let i = this.entries.length - 1; i >= 0 && next >= 0; i--) {
      const item = this.entries[i]?.item;
      if (item?.kind === "message" && isAgentReply(item) && isQuiet(textOf(item.content)) && hidden[next--])
        this.put({ ...item, quiet: true }, i);
    }
  }

  /** Shows `items` as history, e.g. a sleeping session's chat from the activity log. */
  showHistory(items: readonly { item: ChatItem; at?: string }[]) {
    this.replaying = true;
    try {
      for (const { item, at } of items) this.put(item, undefined, at);
      this.startTurn();
    } finally {
      this.replaying = false;
    }
  }

  /**
   * The user's prompt, shown at once (the agent doesn't echo it live). `answersUser`: the reply is owed
   * to the user, so it shows even if flagged.
   */
  addUserMessage(content: acp.ContentBlock[], steering = false, answersUser = false, byAgent = false) {
    this.startMessage("user", content, undefined, steering);
    if (!steering) this.startTurn(answersUser, byAgent);
    else this.turn.answersUser ||= answersUser;
  }

  /**
   * Ends the turn's bookkeeping, and says how it ended. One that failed or was stopped shows everything.
   */
  endTurn(stopReason: string): TurnEnd {
    const ok = stopReason === "end_turn";
    // Its replies are whole now: one that ended up asking something isn't quiet. A failed turn shows them all.
    this.unhide((reply) => !ok || !isQuiet(reply));
    const last = this.entries.slice(this.turn.from).findLast((e) => isAgentReply(e.item));
    const { answersUser, byAgent } = this.turn;
    this.startTurn();
    const by = answersUser ? "user" : byAgent ? "agent" : undefined;
    if (last?.item.kind !== "message") return { ...(by && { by }) };
    const reply = withoutQuietToken(textOf(last.item.content));
    return { ...(by && { by }), reply, ...(ok && last.item.quiet && { quiet: true }) };
  }

  /** Shows the turn's flagged replies after all. */
  private unhide(which: (reply: string) => boolean = () => true) {
    for (let i = this.turn.from; i < this.entries.length; i++) {
      const item = this.entries[i]?.item;
      if (item?.kind === "message" && item.quiet && which(textOf(item.content)))
        this.put({ ...item, quiet: undefined }, i);
    }
  }

  /** What comes next is a new turn's: nothing shown so far belongs to it. */
  startTurn(answersUser = false, byAgent = false) {
    this.turn = { from: this.entries.length, answersUser, byAgent, asked: false };
  }

  private isHidden(role: MessageRole, content: acp.ContentBlock[]) {
    const { answersUser, asked } = this.turn;
    if (role !== "agent" || this.replaying || answersUser || asked) return undefined;
    return mayBeQuiet(textOf(content)) || undefined;
  }

  /** The agent said it needs the user, so its turn shows what it said. */
  markAsking() {
    this.record({ type: "needs_you" });
    this.turn.asked = true;
    this.unhide();
  }

  addError(message: string) {
    this.record({ type: "error", message });
    this.put({ kind: "error", message });
  }

  /** Shows a permission request and waits, however long, for an answer or a cancel. */
  async requestPermission(
    request: acp.RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<acp.RequestPermissionResponse> {
    const item: PendingItem = {
      kind: "permission",
      requestId: randomUUID(),
      // Codex names no title for some (our own tools'): the call's, as the chat shows it.
      toolCall: {
        ...request.toolCall,
        title: request.toolCall.title ?? this.toolTitle(request.toolCall.toolCallId),
      },
      options: request.options,
    };
    const outcome = await this.wait(item, { outcome: "cancelled" }, signal);
    return { outcome };
  }

  /**
   * Shows a form question and waits, however long, for an answer or a cancel. A form whose
   * schema we can't check is cancelled at once.
   */
  askQuestion(
    request: acp.ElicitationFormMode & acp.ElicitationSessionScope & Pick<acp.CreateElicitationRequest, "message">,
    signal: AbortSignal,
  ): Promise<acp.CreateElicitationResponse> {
    let check: ZodType;
    try {
      // Extra fields are refused, so only what the agent asked for reaches it. `pattern` is
      // dropped: an agent-supplied regex could backtrack for minutes on the event loop.
      const properties = Object.fromEntries(
        Object.entries(request.requestedSchema.properties ?? {}).map(([k, p]) => {
          const { pattern: _, ...rest } = p as Record<string, unknown>;
          return [k, rest];
        }),
      );
      check = z.fromJSONSchema({
        ...request.requestedSchema,
        properties,
        type: "object",
        additionalProperties: false,
      } as never);
    } catch (e) {
      this.addError(`can't show the agent's question: ${e instanceof Error ? e.message : String(e)}`);
      return Promise.resolve({ action: "cancel" });
    }
    const item: PendingItem = {
      kind: "question",
      requestId: randomUUID(),
      message: request.message,
      requestedSchema: request.requestedSchema,
      ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}),
    };
    return this.wait<QuestionAnswer>(item, { action: "cancel" }, signal, check);
  }

  /** Answers a waiting permission request. Returns false if there's no such request or option. */
  answerPermission(requestId: string, optionId: string): boolean {
    const { pending, item } = this.waiting(requestId);
    if (item?.kind !== "permission" || !item.options.some((o) => o.optionId === optionId)) return false;
    pending?.settle({ outcome: "selected", optionId });
    return true;
  }

  /**
   * Answers a waiting question. Returns false if there's no such question; throws AnswerError if
   * accepted content doesn't fit its schema.
   */
  answerQuestion(requestId: string, answer: QuestionAnswer): boolean {
    const { pending, item } = this.waiting(requestId);
    if (item?.kind !== "question" || !pending) return false;
    if (answer.action === "accept") {
      const parsed = pending.check?.safeParse(answer.content);
      if (parsed && !parsed.success) throw new AnswerError(z.prettifyError(parsed.error));
    }
    pending.settle(answer);
    return true;
  }

  /** The oldest request waiting on an answer, and what it asks. */
  private waitingOn(): AgentSession["waiting"] {
    const [first] = this.pending.values();
    if (!first) return undefined;
    const request = this.entries[first.index]?.item;
    if (request?.kind === "question") return { kind: "question", text: request.message, since: first.since, request };
    if (request?.kind === "permission")
      return {
        kind: "permission",
        text: request.toolCall.title ?? request.toolCall.toolCallId,
        since: first.since,
        request,
      };
    return undefined;
  }

  /** Resolves every waiting request as cancelled. */
  cancelPending() {
    for (const { cancel } of [...this.pending.values()]) cancel();
  }

  /** Shows `item` and waits for its outcome; `cancelled` if the agent withdraws it or it's cancelled. */
  private wait<O extends NonNullable<PendingItem["outcome"]>>(
    item: PendingItem,
    cancelled: O,
    signal: AbortSignal,
    check?: ZodType,
  ): Promise<O> {
    // A turn that needs the user shows what it said.
    this.turn.asked = true;
    this.unhide();
    const index = this.put(item);
    return new Promise((resolve) => {
      const settle = (outcome: O) => {
        if (!this.pending.delete(item.requestId)) return;
        this.recordOutcome(item, outcome);
        const current = this.entries[index]?.item;
        if (current?.kind === item.kind) this.put({ ...current, outcome } as PendingItem, index);
        this.setSession(this.session);
        resolve(outcome);
      };
      this.pending.set(item.requestId, {
        index,
        since: new Date().toISOString(),
        check,
        cancel: () => settle(cancelled),
        settle: settle as Pending["settle"],
      });
      this.setSession(this.session);
      // Recorded once the session shows it waiting, so whoever hears of it sees what it asks.
      this.recordRequest(item);
      signal.addEventListener("abort", () => settle(cancelled), { once: true });
    });
  }

  private recordRequest(item: PendingItem) {
    const { requestId } = item;
    if (item.kind === "question")
      return this.record({
        type: "question_request",
        requestId,
        message: item.message,
        ...(item.toolCallId ? { toolCallId: item.toolCallId } : {}),
        requestedSchema: item.requestedSchema,
      });
    this.record({
      type: "permission_request",
      requestId,
      toolCallId: item.toolCall.toolCallId,
      ...(item.toolCall.title ? { title: item.toolCall.title } : {}),
      options: item.options.map(({ optionId, name }) => ({ optionId, name })),
    });
  }

  private recordOutcome(item: PendingItem, outcome: NonNullable<PendingItem["outcome"]>) {
    const { requestId } = item;
    if ("action" in outcome)
      return this.record({
        type: "question_answer",
        requestId,
        action: outcome.action,
        ...(outcome.action === "accept" ? { content: summarize(outcome.content) } : {}),
      });
    this.record({
      type: "permission_answer",
      requestId,
      ...(outcome.outcome === "selected" ? { optionId: outcome.optionId } : {}),
    });
  }

  /** A waiting request and its item. */
  private waiting(requestId: string): { pending?: Pending; item?: ChatItem } {
    const pending = this.pending.get(requestId);
    return { pending, item: pending && this.entries[pending.index]?.item };
  }

  /** Drops the chat: the transcript is the source of truth, and a reload starts a new epoch. */
  clear() {
    this.cancelPending();
    this.entries.length = 0;
    this.toolCalls.clear();
    this.openMessage = undefined;
    this.planIndex = undefined;
  }

  /**
   * Starts a new epoch for a reload of the same session (waking it), keeping its watchers: they
   * get a reset, `session` and the slash commands, and the reload's replay rebuilds the chat.
   */
  restart(session: AgentSession): this {
    this.clear();
    this.currentEpoch = randomUUID();
    const reset = this.event(++this.seq, { type: "reset", epoch: this.currentEpoch });
    if (!this.held) for (const listener of this.listeners) listener(reset);
    this.setSession(session);
    this.commandsEntry = { seq: ++this.seq, commands: this.commands };
    this.emit(this.commandsEntry.seq, { type: "commands", commands: this.commands });
    return this;
  }

  private appendChunk(role: MessageRole, { content: block, messageId }: acp.ContentChunk) {
    const current = this.openMessage;
    const same = current?.role === role && (current.messageId ?? null) === (messageId ?? null);
    const at = same ? current.index : undefined;
    const open = at === undefined ? undefined : this.entries[at]?.item;
    if (open?.kind !== "message") return this.startMessage(role, [block], messageId);
    const last = open.content.at(-1);
    const content =
      last?.type === "text" && block.type === "text"
        ? [...open.content.slice(0, -1), { ...last, text: last.text + block.text }]
        : [...open.content, block];
    this.put({ ...open, content, quiet: this.replaying ? open.quiet : this.isHidden(role, content) }, at);
  }

  /** A new message, open for chunks of its role. A user message also starts a new turn's plan. */
  private startMessage(role: MessageRole, content: acp.ContentBlock[], messageId?: string | null, steering = false) {
    this.openMessage = {
      role,
      index: this.put({
        kind: "message",
        role,
        content,
        ...(steering && { steering }),
        ...(this.isHidden(role, content) && { quiet: true }),
      }),
      messageId,
    };
    if (role === "user") this.planIndex = undefined;
  }

  /** Sets the item at `index`, or appends it; returns its index. */
  private put(item: ChatItem, index?: number, loggedAt?: string): number {
    const seq = ++this.seq;
    const at = index ?? this.entries.length;
    const history = index === undefined ? this.replaying : (this.entries[at]?.history ?? this.replaying);
    // When it first appeared; replayed transcript items have no time.
    const time =
      index === undefined
        ? (loggedAt ?? (this.replaying ? undefined : new Date().toISOString()))
        : this.entries[at]?.at;
    this.entries[at] = { seq, history, item, ...(time && { at: time }) };
    if (index === undefined) this.openMessage = undefined;
    this.emit(seq, { type: "item", index: at, history, item, ...(time && { at: time }) });
    return at;
  }

  private emit(seq: number, event: SessionEvent) {
    if (this.held) return;
    const e = this.event(seq, event);
    for (const listener of this.listeners) listener(e);
  }

  private event(seq: number, event: SessionEvent): StreamEvent {
    return { id: `${this.currentEpoch}:${seq}`, event };
  }
}

const isAgentReply = (item: ChatItem) => item.kind === "message" && item.role === "agent";
const textOf = (blocks: readonly acp.ContentBlock[]) => blocks.map((b) => (b.type === "text" ? b.text : "")).join("");
