import { randomUUID } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import {
  isMcpServerAcp,
  type McpOperationContext,
  type McpOutcome,
  type McpServerRegistration,
} from "@agentclientprotocol/sdk/unstable";
import type { AgentCliId } from "@meatspace/shared";
import { Adapter } from "./adapter";
import type { EnvChange } from "./adapters";
import { EventStore } from "./event-store";
import type { AgentProcess } from "./process";
import {
  type AgentRequest,
  type AllowedModes,
  type Attachment,
  type Command,
  type CommandBody,
  type Done,
  fromWire,
  type HolderInterface,
  type HolderMessage,
  type Outcome,
  type RequestAnswer,
  type SessionEvent,
  type SessionHappening,
  type Snapshot,
  type ToolCall,
  toWire,
} from "./protocol";
import { PROTOCOL } from "./versions";

type Running = {
  id: string;
  cli: AgentCliId;
  process: Adapter;
  /** It answered initialize. */
  ready: boolean;
};

type Session = {
  id: string;
  adapter: Running;
  tools: McpServerRegistration[];
  mode?: string;
  /** The prompt command it's on. */
  prompt?: string;
  loading: boolean;
  /** The commands in it that aren't done. */
  running: Set<string>;
  closing?: Promise<void>;
};

type OpenRequest = {
  session: Session;
  request: AgentRequest;
  bytes: number;
  settle(answer: RequestAnswer): void;
  cancelled: RequestAnswer;
};

type OpenCall = {
  message: ToolCall;
  bytes: number;
  adapter: Running;
  notify: McpOperationContext["notify"];
  resolve(outcome: McpOutcome): void;
  reject(e: unknown): void;
};

type On<T extends CommandBody["type"]> = Extract<Command, { type: T }>;

/**
 * A command comes again only soon after the first time (the server didn't hear that it arrived, or what it came to), and
 * no others come in between while it's away.
 */
const REMEMBERED_COMMANDS = 1000;

/**
 * How much may wait for the server: what it hasn't been given yet, and what the agents wait for its answer on. Beyond
 * it the agents aren't read any more, and so wait, until the server has taken some.
 */
const MAX_WAITING = 64 * 1024 * 1024;

/** What a starting agent asks of its tools, which is the same each time and so can be told without a server. */
const ABOUT_TOOLS = new Set(["server/discover", "tools/list"]);

/**
 * Runs the agents of one machine: the adapter processes, the ACP connections to them, and what can't be made again
 * while an agent runs (its sessions, its open requests and tool calls, the events the server hasn't confirmed). The
 * server uses agents only through what `attach` gives (see ./protocol.ts), as this may be a process of its own.
 * It knows nothing of what differs between Claude and Codex, and of ACP's updates it reads only the mode.
 */
export class Holder implements HolderInterface {
  private readonly id = randomUUID();
  private generation = 0;
  private listener: ((message: HolderMessage) => void) | undefined;
  /** How much of what the server was sent is still on its way. */
  private backlog = () => 0;
  private readonly queue: HolderMessage[] = [];
  private delivering = false;
  private readonly adapters = new Map<string, Running>();
  private readonly sessions = new Map<string, Session>();
  private readonly requests = new Map<string, OpenRequest>();
  private readonly calls = new Map<string, OpenCall>();
  /** The last commands' ids, oldest first, with what those that are done came to, in case they come again. */
  private readonly taken = new Map<string, Done | undefined>();
  /** The last calls whose answer the agent was given. */
  private readonly answered = new Set<string>();
  /** What each session's tools said about themselves, by the tools' id, then the method. */
  private readonly aboutTools = new Map<string, Map<string, McpOutcome>>();

  constructor(
    /** Runs a CLI's adapter. */
    private readonly spawn: (cli: AgentCliId, env?: EnvChange) => AgentProcess,
    private readonly events = new EventStore(),
    private readonly maxWaiting = MAX_WAITING,
    /** Takes a message to an agent only if it names the modes the session may be in, and the session is in one. */
    private readonly needsModes = false,
  ) {}

  async attach(
    listener: (message: HolderMessage) => void,
    _lost?: () => void,
    backlog: () => number = () => 0,
  ): Promise<Attachment> {
    if (this.listener) throw new Error("another server is attached");
    this.listener = listener;
    this.backlog = backlog;
    const generation = ++this.generation;
    const current = () => this.generation === generation && this.listener !== undefined;
    return {
      protocol: PROTOCOL,
      holder: this.id,
      pid: process.pid,
      packages: import.meta.url,
      generation,
      snapshot: this.snapshot(),
      events: this.events.deliverAll(),
      send: (command) => {
        if (current()) void this.run(command);
      },
      confirm: (session, n) => {
        if (current()) this.events.confirm(session, n);
      },
      detach: () => {
        if (!current()) return;
        this.listener = undefined;
        this.backlog = () => 0;
        this.queue.length = 0;
      },
    };
  }

  /** Ends every adapter. */
  end() {
    for (const id of [...this.adapters.keys()]) this.stopAdapter(id);
  }

  private hasRoom(): boolean {
    let waiting = this.events.undelivered + this.backlog();
    for (const { bytes } of this.calls.values()) waiting += bytes;
    for (const { bytes } of this.requests.values()) waiting += bytes;
    return waiting < this.maxWaiting;
  }

  private snapshot(): Snapshot {
    return {
      adapters: [...this.adapters.values()].map(({ id, cli, ready }) => ({ adapter: id, cli, ready })),
      sessions: [...this.sessions.values()].map(({ id, adapter, mode, prompt, loading, tools, running }) => ({
        session: id,
        adapter: adapter.id,
        n: this.events.last(id),
        ...(this.events.dropped(id) && { dropped: this.events.dropped(id) }),
        ...(mode !== undefined && { mode }),
        ...(prompt !== undefined && { prompt }),
        ...(loading && { loading }),
        tools: tools.map(({ serverId }) => serverId),
        running: [...running],
      })),
      requests: [...this.requests].map(([request, open]) => ({ request, session: open.session.id, ...open.request })),
      calls: [...this.calls.values()].map(({ message }) => message),
    };
  }

  /**
   * Gives the server a message at once, but never one within another: what comes of handling a message waits until
   * that's done.
   */
  private deliver(message: HolderMessage) {
    if (!this.listener) return;
    this.queue.push(message);
    if (this.delivering) return;
    this.delivering = true;
    try {
      for (let next = this.queue.shift(); next; next = this.queue.shift()) {
        try {
          this.listener?.(next);
        } catch (e) {
          console.error(`agents: handling ${next.type} failed:`, e);
        }
      }
    } finally {
      this.delivering = false;
    }
  }

  private happened(session: Session, happening: SessionHappening): SessionEvent {
    const event = this.events.add(session.id, session.adapter.id, happening, this.listener !== undefined);
    this.deliver({ type: "event", event });
    return event;
  }

  private async run(command: Command) {
    // It's only told again what became of the call.
    if (this.taken.has(command.id) && command.type !== "tool_answer") return this.again(command);
    this.taken.set(command.id, undefined);
    const [oldest] = this.taken.keys();
    if (this.taken.size > REMEMBERED_COMMANDS && oldest) this.taken.delete(oldest);
    // These have no end of their own: an answer's is the event, a tool's nothing.
    if (command.type === "answer") return this.answer(command);
    if (command.type === "tool_notify" || command.type === "tool_answer") return this.toolSays(command);
    let outcome: Outcome;
    let session: Session | undefined;
    try {
      session = "session" in command ? this.loaded(command) : undefined;
      session?.running.add(command.id);
      const result = await this.execute(command, session);
      if (command.type === "start") session = this.sessions.get((result as acp.NewSessionResponse).sessionId);
      if (command.type === "load")
        session = this.loaded({ adapter: command.adapter, session: command.params.sessionId });
      outcome = { result: result ?? null };
    } catch (e) {
      outcome = { error: toWire(e) };
    }
    session?.running.delete(command.id);
    if (session?.prompt === command.id) delete session.prompt;
    const done: Done = { command: command.id, kind: command.type, outcome };
    if (this.taken.has(command.id)) this.taken.set(command.id, done);
    if (session && this.sessions.get(session.id) === session) this.happened(session, { type: "done", ...done });
    else this.deliver({ type: "done", ...done });
    if (command.type === "close" && session) this.drop(session);
  }

  /** What a command that came before came to, if it's done. */
  private again({ id, type }: Command) {
    const done = this.taken.get(id);
    if (!done) return;
    // It has ended since, which the server may not have heard either.
    const gone = type === "adapter_start" && "result" in done.outcome && !this.adapters.has(id);
    const outcome = gone ? { error: toWire(new Error("the agent process ended")) } : done.outcome;
    this.deliver({ type: "done", ...done, outcome });
  }

  private execute(command: Command, session: Session | undefined): unknown {
    if (command.refused !== undefined) throw new Error(command.refused);
    switch (command.type) {
      case "adapter_start":
        return this.startAdapter(command);
      case "adapter_stop":
        return this.stopAdapter(command.adapter);
      case "adapter_request":
        return this.adapter(command.adapter).process.agent.request(command.method, command.params);
      case "start":
        return this.start(command);
      case "load":
        return this.load(command);
    }
    if (!session) {
      // It's closed already.
      if (command.type === "close" || command.type === "cancel") return undefined;
      throw new Error("the session isn't loaded");
    }
    const { agent } = session.adapter.process;
    const sessionId = session.id;
    switch (command.type) {
      case "close":
        return this.close(session);
      case "prompt":
        this.checkMode(session, command.modes);
        session.prompt = command.id;
        return agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: command.prompt });
      case "steer":
        this.checkMode(session, command.modes);
        return agent.request("_session/steering", {
          sessionId,
          prompt: command.prompt,
          _meta: { steering: { idleBehavior: "promptRequired" } },
        });
      case "cancel":
        return agent.notify(acp.methods.agent.session.cancel, { sessionId });
      case "set_mode":
        return this.changingMode(
          session,
          agent.request(acp.methods.agent.session.setMode, { sessionId, modeId: command.modeId }),
          () => command.modeId,
        );
      case "set_option":
        return this.changingMode(
          session,
          agent.request(acp.methods.agent.session.setConfigOption, {
            sessionId,
            configId: command.configId,
            value: command.value,
          }),
          modeAmong,
        );
    }
  }

  private checkMode(session: Session, allowed: AllowedModes | undefined) {
    if (allowed === "any" || (!allowed && !this.needsModes)) return;
    if (session.mode === undefined || !allowed?.includes(session.mode))
      throw new Error(
        `the session is in a permission mode that isn't allowed here (${session.mode ?? "it isn't known"})`,
      );
  }

  /** The session's mode isn't known until the request, which may change it, is answered. The agent may say it before. */
  private async changingMode<T>(session: Session, request: Promise<T>, now: (result: T) => string | undefined) {
    const before = session.mode;
    delete session.mode;
    try {
      const result = await request;
      session.mode = now(result) ?? session.mode ?? before;
      return result;
    } catch (e) {
      // It was refused.
      session.mode ??= before;
      throw e;
    }
  }

  private adapter(id: string): Running {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new Error("the agent process isn't running");
    return adapter;
  }

  private loaded({ adapter, session }: { adapter: string; session: string }): Session | undefined {
    const s = this.sessions.get(session);
    return s?.adapter.id === adapter ? s : undefined;
  }

  private async startAdapter({ id, cli, clientCapabilities, env }: On<"adapter_start">) {
    if (this.adapters.has(id)) throw new Error("this agent process is running already");
    const adapter: Running = {
      id,
      cli,
      ready: false,
      process: new Adapter(this.spawn(cli, env), {
        update: (notification) => this.update(adapter, notification),
        permission: (params, signal) =>
          this.ask(adapter, params.sessionId, { kind: "permission", params }, signal, {
            outcome: { outcome: "cancelled" },
          }),
        question: (params, signal) =>
          this.ask(
            adapter,
            "sessionId" in params ? String(params.sessionId) : undefined,
            { kind: "question", params },
            signal,
            {
              action: "cancel",
            },
          ),
        // One that ends before it's ready is a start that failed.
        gone: (reason, lost) => adapter.ready && this.gone(adapter, reason, lost),
        exited: (status) => this.deliver({ type: "adapter_exited", adapter: id, status }),
        room: () => this.hasRoom(),
      }),
    };
    this.adapters.set(id, adapter);
    try {
      const answer = await adapter.process.initialize(clientCapabilities);
      adapter.ready = true;
      return answer;
    } catch (e) {
      this.adapters.delete(id);
      throw e;
    }
  }

  private stopAdapter(id: string) {
    const adapter = this.adapters.get(id);
    if (!adapter) return;
    this.adapters.delete(id);
    for (const session of this.on(adapter)) {
      this.drop(session);
      // The server ended it, so it needs nothing more of it.
      this.events.confirm(session.id, this.events.last(session.id));
    }
    for (const [call, open] of [...this.calls]) if (open.adapter === adapter) this.dropCall(call, new Error("stopped"));
    adapter.process.kill();
  }

  private gone(adapter: Running, reason: string, lost: boolean) {
    if (!this.adapters.delete(adapter.id)) return;
    const why = { reason, ...(lost && { lost: true as const }) };
    const events = this.on(adapter).map((session) => {
      this.drop(session);
      return this.events.add(session.id, adapter.id, { type: "gone", ...why }, this.listener !== undefined);
    });
    this.deliver({ type: "adapter_gone", adapter: adapter.id, ...why, events });
  }

  private on(adapter: Running) {
    return [...this.sessions.values()].filter((s) => s.adapter === adapter);
  }

  private async start({ adapter: id, params }: On<"start">) {
    const adapter = this.adapter(id);
    const tools = this.serve(adapter, params.mcpServers);
    try {
      const answer = await adapter.process.agent.request(acp.methods.agent.session.new, params);
      if (this.sessions.has(answer.sessionId)) throw new Error(`session ${answer.sessionId} is loaded already`);
      const session: Session = { id: answer.sessionId, adapter, tools, loading: false, running: new Set() };
      if (answer.modes) session.mode = answer.modes.currentModeId;
      if (this.adapters.get(id) === adapter) this.sessions.set(session.id, session);
      return answer;
    } catch (e) {
      await this.disposeAll(tools);
      throw e;
    }
  }

  private async load({ adapter: id, params }: On<"load">) {
    await this.sessions.get(params.sessionId)?.closing?.catch(() => undefined);
    const adapter = this.adapter(id);
    if (this.sessions.has(params.sessionId)) throw new Error(`session ${params.sessionId} is loaded already`);
    const session: Session = {
      id: params.sessionId,
      adapter,
      tools: this.serve(adapter, params.mcpServers),
      loading: true,
      running: new Set(),
    };
    // From the start, as the adapter replays its history as updates before it answers.
    this.sessions.set(session.id, session);
    try {
      const answer = await adapter.process.agent.request(acp.methods.agent.session.load, params);
      session.loading = false;
      if (answer.modes) session.mode = answer.modes.currentModeId;
      return answer;
    } catch (e) {
      // Part of it may be loaded.
      await this.close(session).catch(() => undefined);
      this.drop(session);
      throw e;
    }
  }

  private close(session: Session): Promise<void> {
    session.closing ??= (async () => {
      try {
        await session.adapter.process.agent.request(acp.methods.agent.session.close, { sessionId: session.id });
      } finally {
        for (const [id, open] of [...this.requests]) if (open.session === session) this.withdraw(id);
        // Only now, as the agent may use its tools until it's closed.
        await this.disposeAll(session.tools);
      }
    })();
    return session.closing;
  }

  /** It isn't loaded any more, and nothing it waited for matters. */
  private drop(session: Session) {
    for (const [id, open] of [...this.requests]) {
      if (open.session !== session) continue;
      this.requests.delete(id);
      open.settle(open.cancelled);
    }
    for (const { serverId } of session.tools) this.aboutTools.delete(serverId);
    if (this.sessions.get(session.id) === session) this.sessions.delete(session.id);
  }

  private update(adapter: Running, notification: acp.SessionNotification) {
    const session = this.loaded({ adapter: adapter.id, session: notification.sessionId });
    // Also what a new session says before its start is answered: no one knows it yet.
    if (!session) return;
    if (notification.update.sessionUpdate === "current_mode_update") session.mode = notification.update.currentModeId;
    this.happened(session, { type: "update", update: notification, ...(session.loading && { replay: true }) });
  }

  /** Waits for the server's answer, however long; `cancelled` if the agent withdraws the request. */
  private async ask<A extends RequestAnswer>(
    adapter: Running,
    sessionId: string | undefined,
    request: AgentRequest,
    signal: AbortSignal,
    cancelled: A,
  ): Promise<A> {
    const session = sessionId === undefined ? undefined : this.loaded({ adapter: adapter.id, session: sessionId });
    if (!session || signal.aborted) return cancelled;
    const id = randomUUID();
    return new Promise((resolve) => {
      const settle = resolve as OpenRequest["settle"];
      this.requests.set(id, { session, request, bytes: sizeOf(request), cancelled, settle });
      signal.addEventListener("abort", () => this.withdraw(id), { once: true });
      this.happened(session, { type: "request", request: id, ...request });
    });
  }

  private withdraw(id: string) {
    const open = this.requests.get(id);
    if (!open) return;
    this.requests.delete(id);
    this.happened(open.session, { type: "withdrawn", request: id });
    open.settle(open.cancelled);
  }

  private answer({ session, request, answer }: On<"answer">) {
    const open = this.requests.get(request);
    if (!open || open.session.id !== session) return;
    if (!fits(answer, open.request)) return console.error(`agents: an answer that doesn't fit ${open.request.kind}`);
    this.requests.delete(request);
    this.happened(open.session, { type: "answered", request, answer });
    open.settle(answer);
  }

  private serve(adapter: Running, servers: acp.McpServer[]): McpServerRegistration[] {
    return (servers as unknown[]).filter(isMcpServerAcp).map((server) => {
      this.aboutTools.set(server.serverId, new Map());
      return adapter.process.serve(server, (context) => this.callTool(adapter, context));
    });
  }

  /** Ends their calls first, which each dispose waits for. */
  private async disposeAll(tools: McpServerRegistration[]) {
    await Promise.all(tools.map((t) => t.dispose()));
    for (const { serverId } of tools) this.aboutTools.delete(serverId);
  }

  /** The server runs the tool. This waits only as long as the agent does, so closing a session never hangs on a tool. */
  private callTool(adapter: Running, { signal, notify, ...context }: McpOperationContext): Promise<McpOutcome> {
    const known = this.listener ? undefined : this.aboutTools.get(context.serverId)?.get(context.method);
    if (known) return Promise.resolve(known);
    const call = randomUUID();
    const message: ToolCall = { type: "tool_call", call, server: context.serverId, context };
    return new Promise((resolve, reject) => {
      this.calls.set(call, { message, bytes: sizeOf(message), adapter, notify, resolve, reject });
      signal.addEventListener("abort", () => this.dropCall(call, signal.reason), { once: true });
      this.deliver(message);
    });
  }

  private dropCall(call: string, reason: unknown) {
    const open = this.calls.get(call);
    if (!open) return;
    this.calls.delete(call);
    this.deliver({ type: "tool_call_gone", call });
    open.reject(reason);
  }

  private toolSays(command: On<"tool_notify" | "tool_answer">) {
    const open = this.calls.get(command.call);
    if (command.type === "tool_notify") {
      if (!open) return;
      // Failing means that the connection is closing, which ends the call by itself.
      void open.notify(command.method, command.params).catch(() => undefined);
      return;
    }
    if (!open)
      return this.deliver({
        type: this.answered.has(command.call) ? "tool_answered" : "tool_call_gone",
        call: command.call,
      });
    this.calls.delete(command.call);
    this.answered.add(command.call);
    const [oldest] = this.answered;
    if (this.answered.size > REMEMBERED_COMMANDS && oldest) this.answered.delete(oldest);
    if ("failed" in command.outcome) open.reject(fromWire(command.outcome.failed));
    else {
      this.remember(open.message, command.outcome);
      open.resolve(command.outcome);
    }
    this.deliver({ type: "tool_answered", call: command.call });
  }

  private remember({ server, context }: ToolCall, outcome: McpOutcome) {
    if (!ABOUT_TOOLS.has(context.method) || "error" in outcome) return;
    this.aboutTools.get(server)?.set(context.method, outcome);
  }
}

/** The mode among a session's options, for an agent that has it there. */
function modeAmong({ configOptions }: acp.SetSessionConfigOptionResponse): string | undefined {
  const mode = configOptions?.find((o) => o.category === "mode" || o.id === "mode");
  return mode && "currentValue" in mode && typeof mode.currentValue === "string" ? mode.currentValue : undefined;
}

const sizeOf = (message: unknown) => Buffer.byteLength(JSON.stringify(message));

/** Whether an answer is one the request can have. */
function fits(answer: RequestAnswer, request: AgentRequest): boolean {
  if (request.kind === "question") return "action" in answer;
  if (!("outcome" in answer)) return false;
  const { outcome } = answer as acp.RequestPermissionResponse;
  return outcome.outcome === "cancelled" || request.params.options.some((o) => o.optionId === outcome.optionId);
}
