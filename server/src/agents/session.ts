import { randomUUID } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import type { AgentSession, ChatItem, QuestionAnswer, SessionEvent } from "@meatspace/shared";
import { isQuiet, type Marker, markerOf, plainReply, QUIET_TOKEN, withoutMarkers } from "@meatspace/shared";
import { type ZodType, z } from "zod";
import { type ActivityInput, summarize } from "../activity/log";
import type { AgentRequest, RequestAnswer } from "./holder/protocol";
import { toolNameOf, withToolName } from "./toolName";
import { type Reply, TurnTracker } from "./turn";

/** A server-sent event: `id` is `<epoch>:<seq>`. */
export type StreamEvent = { id: string; event: SessionEvent };
export type Listener = (e: StreamEvent) => void;

type Entry = { seq: number; history: boolean; item: ChatItem; at?: string };
type MessageRole = "user" | "agent" | "thought";
/** A request the agent is waiting on the user for. */
type PendingItem = Extract<ChatItem, { kind: "permission" | "question" }>;
/** A waiting request. */
type Pending = {
  /** Where its item is. */
  index: number;
  /** When it was asked. */
  since: string;
  /** Checks a question's answer. */
  check?: ZodType | undefined;
  /** Meatspace asks it itself: nothing the agent says settles it. */
  own?: boolean;
  /** Gives whoever asked an answer; `settleRequest` follows once it counts. */
  answer: (answer: RequestAnswer) => void;
};

/** An answer that doesn't fit the question's schema. */
/** The marker Claude Code writes into a transcript when a turn is cut off. */
const INTERRUPT_MARKER = /^\[Request interrupted by user( for tool use)?\]$/;
export const STOPPED = "Stopped";
export const CUT_OFF_BY_RESTART = "Cut off by a Meatspace restart";

/**
 * How a turn ended. `quiet`: on a reply flagged as not news, which nothing needed the user for. `by`: who started it, the user
 * (also if they wrote into it) or another agent; neither for one that Meatspace, a schedule or the agent itself did.
 * `reply`: its last message, if it wrote any.
 */
export type TurnEnd = { quiet?: true; by?: "user" | "agent"; reply?: string; needs?: Marker };

/** Whether a message has anything to show besides its markers. */
const saysSomething = (item: ChatItem) => item.kind === "message" && withoutMarkers(textOf(item.content)).trim() !== "";

/**
 * Where in `items`, one turn's, its closing reply is, if that can stand in for earlier ones: with nothing but markers
 * and no tool call after it, and not flagged as not news. -1 if there's none.
 */
export function wholeReplyOf(items: readonly ChatItem[]): number {
  const at = items.findLastIndex((i) => isAgentReply(i) && saysSomething(i));
  if (at < 0 || items.slice(at).some((i) => i.kind === "tool_call")) return -1;
  // The flag itself, not isQuiet: one that goes on asking is news all the same, but it isn't the update written again.
  const flagged = [items[at], items.findLast(isAgentReply)].some(
    (i) => i?.kind === "message" && textOf(i.content).trimStart().startsWith(QUIET_TOKEN),
  );
  return flagged ? -1 : at;
}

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
  /** Where the running turn's items begin. */
  private turnFrom = 0;
  private openMessage?: { role: MessageRole; index: number; messageId?: string | null };
  private planIndex?: number;
  private sessionEntry: { seq: number; session: AgentSession };
  /**
   * While held (see hold), the chat as it was when the hold began, which a watcher arriving then
   * is sent; watchers are sent nothing else until release.
   */
  private held?: StreamEvent[];
  /** While what's in the log already is shown again (see resume): when it was logged. */
  private resuming?: { at?: string | undefined };
  private commandsEntry: { seq: number; commands: acp.AvailableCommand[] } = { seq: 0, commands: [] };

  /** `record` gets the activity this class sees: errors, and requests with their answers. `turn` is the session's. */
  constructor(
    session: AgentSession,
    private readonly log: (input: ActivityInput) => void,
    private readonly turn: Pick<TurnTracker, "reply" | "asks"> = new TurnTracker(),
    private readonly nameOf: (address: string) => string | undefined = () => undefined,
  ) {
    this.sessionEntry = { seq: ++this.seq, session };
  }

  private record(input: ActivityInput) {
    if (!this.resuming) this.log(input);
  }

  get epoch(): string {
    return this.currentEpoch;
  }

  /** Whether the agent is waiting on an answer to a permission request or question. */
  get hasPending(): boolean {
    return this.pending.size > 0;
  }

  /** Whether this request waits on an answer. */
  isPending(requestId: string): boolean {
    return this.pending.has(requestId);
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

  /** Whether a turn Claude Code started by itself, as its hook said, is under way. */
  showOwnTurn(on: boolean) {
    if (on !== !!this.session.ownTurn) this.setSession({ ...this.session, ownTurn: on || undefined });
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
        return plainReply(item.content.map((b) => (b.type === "text" ? b.text : `[${b.type}]`)).join(""));
    }
    return undefined;
  }

  /** The agent's own name for the tool behind a call. */
  toolName(toolCallId: string): string | undefined {
    const index = this.toolCalls.get(toolCallId);
    const item = index === undefined ? undefined : this.entries[index]?.item;
    return item?.kind === "tool_call" ? item.name : undefined;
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
      if (status !== "completed") return;
      if (!this.replaying) this.record({ type: "compacted" });
      this.put({ kind: "notice", notice: { severity: "info", title: "Compacted" } });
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
        this.put({ kind: "tool_call", toolCall, ...(name && { name }) }, index);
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
    replies: ReadonlyMap<string, boolean> = new Map(),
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
      this.markReplayed(replies);
      this.startTurn();
    } finally {
      this.replaying = false;
      this.replayRequests = new Map();
      this.replayInterrupts = [];
    }
  }

  /**
   * The transcript doesn't say where its turns ended, so `replies` (from the log) says which texts were a turn's last,
   * and whether whole.
   */
  private markReplayed(replies: ReadonlyMap<string, boolean>) {
    for (const [i, { item }] of this.entries.entries()) {
      const whole = item.kind === "message" && isAgentReply(item) ? replies.get(textOf(item.content)) : undefined;
      if (whole !== undefined) this.markReply(i, whole);
    }
  }

  private markReply(index: number, whole = false) {
    const item = this.entries[index]?.item;
    if (item?.kind === "message") this.put({ ...item, reply: true, ...(whole && { whole }) }, index);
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

  /** Shows, within `show`, what's in the log already, since `at`, of a turn that still runs: nothing of it is logged again. */
  resume(show: () => void, at?: string) {
    this.resuming = { at };
    try {
      show();
    } finally {
      this.resuming = undefined;
    }
  }

  /** Adds an item of the turn that still runs, within `resume`. */
  addLogged(item: ChatItem) {
    this.put(item);
    if (item.kind === "message" && item.role === "user") {
      this.planIndex = undefined;
      if (!item.steering) this.startTurn();
    }
  }

  /** The user's prompt, shown at once (the agent doesn't echo it live). */
  addUserMessage(content: acp.ContentBlock[], steering = false) {
    this.startMessage("user", content, undefined, steering);
    if (!steering) this.startTurn();
  }

  /** Says how the turn that's over ended, its reply being for `reply`; `whole`: its closing reply may be one. */
  endTurn(stopReason: string, { answersUser, byAgent, asked }: Reply, whole = false): TurnEnd {
    const at = this.entries.findLastIndex((e, i) => i >= this.turnFrom && isAgentReply(e.item));
    // One that's only a marker leaves the text before it as what's shown.
    const said = this.entries.findLastIndex(
      (e, i) => i >= this.turnFrom && isAgentReply(e.item) && saysSomething(e.item),
    );
    const closing = whole ? wholeReplyOf(this.entries.slice(this.turnFrom).map((e) => e.item)) : -1;
    this.markReply(said, closing >= 0);
    this.startTurn();
    const by = answersUser ? "user" : byAgent ? "agent" : undefined;
    const last = this.entries[at]?.item;
    if (last?.kind !== "message") return { ...(by && { by }) };
    const text = textOf(last.content);
    const needs = markerOf(text);
    // Its reply is whole now: one that ended up asking something is news, as is any of a turn that failed.
    const unasked = stopReason === "end_turn" && !answersUser && !asked;
    // A turn with nothing but markers to show, flagged as not news, leaves what stands standing: a need for the user with it.
    if (unasked && said < 0 && text.trimStart().startsWith(QUIET_TOKEN))
      return { ...(by && { by }), reply: "", quiet: true };
    const quiet = unasked && isQuiet(text);
    return {
      ...(by && { by }),
      reply: plainReply(text),
      ...(needs && { needs }),
      ...(quiet && { quiet }),
    };
  }

  /** What comes next is a new turn's: nothing shown so far belongs to it. */
  startTurn() {
    this.turnFrom = this.entries.length;
  }

  /** The agent said it needs the user, so its turn is news whatever its reply is flagged. */
  markAsking() {
    this.record({ type: "needs_you" });
    this.turn.asks();
  }

  addError(message: string) {
    this.record({ type: "error", message });
    this.put({ kind: "error", message });
  }

  /**
   * Asks the user something of Meatspace's own, and waits, however long, for an answer or a cancel, which `signal` is
   * too.
   */
  requestPermission(
    params: acp.RequestPermissionRequest,
    signal?: AbortSignal,
  ): Promise<acp.RequestPermissionResponse> {
    const id = randomUUID();
    const cancelled = { outcome: { outcome: "cancelled" as const } };
    if (signal?.aborted) return Promise.resolve(cancelled);
    return new Promise((resolve) => {
      const settle = (answer: RequestAnswer) => {
        signal?.removeEventListener("abort", cancel);
        this.settleRequest(id, answer);
        resolve(answer as acp.RequestPermissionResponse);
      };
      const cancel = () => settle(cancelled);
      signal?.addEventListener("abort", cancel, { once: true });
      this.showRequest(id, { kind: "permission", params }, settle);
      const pending = this.pending.get(id);
      if (pending) pending.own = true;
    });
  }

  /**
   * The call a permission request is about, with what it leaves out and the chat already knows: Codex names no title
   * or input for some (our own tools'), and the tool's name is what says it's one of those.
   */
  private asked(toolCall: acp.ToolCallUpdate): acp.ToolCallUpdate {
    const index = this.toolCalls.get(toolCall.toolCallId);
    const item = index === undefined ? undefined : this.entries[index]?.item;
    const call = item?.kind === "tool_call" ? item : undefined;
    const title = toolCall.title ?? call?.toolCall.title;
    const rawInput = toolCall.rawInput ?? call?.toolCall.rawInput;
    const whole = { ...toolCall, title, ...(rawInput !== undefined && { rawInput }) };
    return call?.name ? withToolName(whole, call.name) : whole;
  }

  /** Who the space a call names is, when that's an address only the server can read. Codex nests the arguments. */
  private addresseeOf({ rawInput }: acp.ToolCallUpdate) {
    const input = rawInput as { spaceId?: unknown; arguments?: { spaceId?: unknown } } | null | undefined;
    const address = input?.spaceId ?? input?.arguments?.spaceId;
    if (typeof address !== "string") return undefined;
    const name = this.nameOf(address);
    return name === undefined ? undefined : { address, name };
  }

  /**
   * Shows what the agent waits for the user on. `answer` gets the user's answer, or a cancel; the request goes on
   * waiting until `settleRequest`. A question that isn't a form we can check is cancelled at once.
   */
  showRequest(requestId: string, request: AgentRequest, answer: (answer: RequestAnswer) => void) {
    if (request.kind === "permission") {
      const { toolCall, options } = request.params;
      const call = this.asked(toolCall);
      const addressee = this.addresseeOf(call);
      const item = { kind: "permission" as const, requestId, toolCall: call, options };
      return this.wait({ ...item, ...(addressee && { addressee }) }, answer);
    }
    const { params } = request;
    if (!acp.CreateElicitationRequest.isForm(params)) return answer({ action: "cancel" });
    let check: ZodType;
    try {
      // Extra fields are refused, so only what the agent asked for reaches it. `pattern` is
      // dropped: an agent-supplied regex could backtrack for minutes on the event loop.
      const properties = Object.fromEntries(
        Object.entries(params.requestedSchema.properties ?? {}).map(([k, p]) => {
          const { pattern: _, ...rest } = p as Record<string, unknown>;
          return [k, rest];
        }),
      );
      check = z.fromJSONSchema({
        ...params.requestedSchema,
        properties,
        type: "object",
        additionalProperties: false,
      } as never);
    } catch (e) {
      this.addError(`can't show the agent's question: ${e instanceof Error ? e.message : String(e)}`);
      return answer({ action: "cancel" });
    }
    const toolCallId = "toolCallId" in params ? params.toolCallId : undefined;
    this.wait(
      {
        kind: "question",
        requestId,
        message: params.message,
        requestedSchema: params.requestedSchema,
        ...(toolCallId ? { toolCallId } : {}),
      },
      answer,
      check,
    );
  }

  /** Answers a waiting permission request. Returns false if there's no such request or option. */
  answerPermission(requestId: string, optionId: string): boolean {
    const { pending, item } = this.waiting(requestId);
    if (item?.kind !== "permission" || !item.options.some((o) => o.optionId === optionId)) return false;
    pending?.answer({ outcome: { outcome: "selected", optionId } });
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
    pending.answer(answer);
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

  /** Answers every waiting request with a cancel. */
  cancelPending() {
    for (const [id, { answer }] of [...this.pending]) answer(this.cancelled(id));
  }

  /** Shows `item` and that the session waits on it. */
  private wait(item: PendingItem, answer: Pending["answer"], check?: ZodType) {
    // A turn that needs the user shows what it said.
    this.turn.asks();
    // One from the log, which doesn't have all of it, is there already.
    const logged = this.resuming
      ? this.entries.findIndex(({ item: i }) => "requestId" in i && i.requestId === item.requestId)
      : -1;
    const index = this.put(item, logged < 0 ? undefined : logged);
    const since = this.entries[index]?.at ?? new Date().toISOString();
    this.pending.set(item.requestId, { index, since, check, answer });
    this.setSession(this.session);
    // Recorded once the session shows it waiting, so whoever hears of it sees what it asks.
    this.recordRequest(item);
  }

  /** The request waits no more: it has `answer`, or was withdrawn. Does nothing if it's settled already. */
  settleRequest(requestId: string, answer: RequestAnswer = this.cancelled(requestId)) {
    const { pending, item } = this.waiting(requestId);
    if (!pending || (item?.kind !== "permission" && item?.kind !== "question")) return;
    const outcome = "action" in answer ? (answer as QuestionAnswer) : answer.outcome;
    this.pending.delete(requestId);
    this.recordOutcome(item, outcome);
    this.put({ ...item, outcome } as PendingItem, pending.index);
    this.setSession(this.session);
  }

  /** As settleRequest, for what the agent or its machine says of one: only of those it asked. */
  agentSettled(requestId: string, answer?: RequestAnswer) {
    if (!this.pending.get(requestId)?.own) this.settleRequest(requestId, answer);
  }

  private cancelled(requestId: string): RequestAnswer {
    return this.waiting(requestId).item?.kind === "question"
      ? { action: "cancel" }
      : { outcome: { outcome: "cancelled" } };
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

  /** Cancels what's waiting, also what the agent isn't there any more to say so of. */
  dropPending() {
    this.cancelPending();
    for (const id of [...this.pending.keys()]) this.settleRequest(id);
  }

  /** Drops the chat: the transcript is the source of truth, and a reload starts a new epoch. */
  clear() {
    this.dropPending();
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
    this.put({ ...open, content }, at);
  }

  /** A new message, open for chunks of its role. A user message also starts a new turn's plan. */
  private startMessage(role: MessageRole, content: acp.ContentBlock[], messageId?: string | null, steering = false) {
    this.openMessage = {
      role,
      index: this.put({ kind: "message", role, content, ...(steering && { steering }) }),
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
        ? (loggedAt ?? this.resuming?.at ?? (this.replaying ? undefined : new Date().toISOString()))
        : this.entries[at]?.at;
    this.entries[at] = { seq, history, item, ...(time && { at: time }) };
    if (index === undefined) this.openMessage = undefined;
    if (item.kind === "tool_call") this.toolCalls.set(item.toolCall.toolCallId, at);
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
