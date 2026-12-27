import { randomUUID } from "node:crypto";
import type { McpServerAdapter } from "@agentclientprotocol/sdk/experimental/mcp-server";
import { McpProtocolError, type McpServerAcpDeclaration } from "@agentclientprotocol/sdk/unstable";
import { asCall, callId } from "./current-call";
import {
  type Attachment,
  type CommandBody,
  type ExitStatus,
  fromWire,
  type HolderInterface,
  type HolderMessage,
  type Outcome,
  type SessionEvent,
  type ToolCall,
  toWire,
} from "./protocol";

/** One session's tools (see ../../chain/tools.ts): handles their MCP requests, and closes them. */
export type ToolsHandler = Pick<McpServerAdapter, "handler" | "close">;

/** Hears of one adapter. */
export type AdapterListener = {
  event(event: SessionEvent): void;
  gone(why: { reason: string; lost?: true; events: SessionEvent[] }): void;
  exited(status: ExitStatus): void;
};

/** A tool call that hasn't ended: it's running, or its answer is on its way to the agent. */
type Call = { control: AbortController; answering: boolean; answered: (() => void)[] };

/** How many of one machine's calls may run at a time. */
const MAX_CALLS = 1000;

/** The server's end of one machine's holder: gives each of its messages to whoever it's for, and runs the tools. */
export class HolderClient {
  private readonly attachment: Attachment;
  /** The commands that aren't done yet. */
  private readonly waiting = new Map<string, (outcome: Outcome) => void>();
  private readonly adapters = new Map<string, AdapterListener>();
  private readonly tools = new Map<string, ToolsHandler>();
  private readonly calls = new Map<string, Call>();
  private stopping = false;

  constructor(
    holder: HolderInterface,
    private readonly host: string,
  ) {
    this.attachment = holder.attach((message) => this.on(message));
  }

  /** The tool calls that were open when it attached, by the server's ids. */
  get openCalls(): string[] {
    return this.attachment.snapshot.calls.map(({ call }) => callId(this.host, call));
  }

  /** Takes no more tool calls: they stay with the holder. */
  takeNoCalls() {
    this.stopping = true;
  }

  /** The id of the holder it's attached to. */
  get holder(): string {
    return this.attachment.holder;
  }

  /** Sends a command; `done` is called within the event of its end. Gives the command's id, a new one if it has none. */
  send(command: CommandBody & { id?: string }, done?: (outcome: Outcome) => void): string {
    const id = command.id ?? randomUUID();
    if (done) this.waiting.set(id, done);
    this.attachment.send({ ...command, id });
    return id;
  }

  /** Sends a command and gives its result, or fails with its error. */
  request<T>(command: CommandBody & { id?: string }): Promise<T> {
    return new Promise((resolve, reject) => {
      this.send(command, (outcome) =>
        "error" in outcome ? reject(fromWire(outcome.error)) : resolve(outcome.result as T),
      );
    });
  }

  /** Starts an adapter, which `listener` hears of from then on; `started` resolves with its answer to initialize. */
  startAdapter<T>(command: Extract<CommandBody, { type: "adapter_start" }>, listener: AdapterListener) {
    let id = "";
    const started = new Promise<T>((resolve, reject) => {
      id = this.send(command, (outcome) => {
        if (!("error" in outcome)) return resolve(outcome.result as T);
        this.adapters.delete(id);
        reject(fromWire(outcome.error));
      });
      this.adapters.set(id, listener);
    });
    return { id, started };
  }

  stopAdapter(adapter: string) {
    this.adapters.delete(adapter);
    this.send({ type: "adapter_stop", adapter });
  }

  confirm(session: string, n: number) {
    this.attachment.confirm(session, n);
  }

  /**
   * Serves tools under an id of their own that is unguessable and unique to this declaration. It goes into one
   * session's `mcpServers`: the adapter gives only that session's agent the way to call it, so each session's tools act
   * as that session alone.
   */
  serve(tools: ToolsHandler): McpServerAcpDeclaration {
    const serverId = `meatspace-${randomUUID()}`;
    this.tools.set(serverId, tools);
    return { type: "acp", name: "meatspace", serverId };
  }

  /** Ends what `serve` began: its calls get no answer any more. */
  async unserve({ serverId }: McpServerAcpDeclaration): Promise<void> {
    const tools = this.tools.get(serverId);
    this.tools.delete(serverId);
    await tools?.close();
  }

  private on(message: HolderMessage) {
    switch (message.type) {
      case "event": {
        const { event } = message;
        const listener = this.adapters.get(event.adapter);
        if (listener) return listener.event(event);
        // Its adapter was stopped.
        this.confirm(event.session, event.n);
        if (event.type === "done") this.done(event.command, event.outcome);
        return;
      }
      case "done":
        return this.done(message.command, message.outcome);
      case "adapter_gone":
        return this.adapters.get(message.adapter)?.gone(message);
      case "adapter_exited": {
        const listener = this.adapters.get(message.adapter);
        this.adapters.delete(message.adapter);
        return listener?.exited(message.status);
      }
      case "tool_call":
        return void this.callTool(message);
      case "tool_answered": {
        const call = this.calls.get(message.call);
        this.calls.delete(message.call);
        for (const told of call?.answered ?? []) told();
        return;
      }
      case "tool_call_gone": {
        const call = this.calls.get(message.call);
        this.calls.delete(message.call);
        return call?.control.abort(new Error("the agent doesn't wait for this call any more"));
      }
    }
  }

  /** A command is done; one that was in a session is so by an event, whose listener calls this. */
  done(command: string, outcome: Outcome) {
    const done = this.waiting.get(command);
    this.waiting.delete(command);
    done?.(outcome);
  }

  private async callTool({ call, server, context }: ToolCall) {
    // What isn't a call of a tool changes nothing, and an agent that's starting waits for it.
    if (this.stopping && context.method === "tools/call") return;
    // A second one under its id would take its place, and the limit wouldn't count it.
    if (this.calls.has(call)) return;
    const open: Call = { control: new AbortController(), answering: false, answered: [] };
    const full = this.calls.size >= MAX_CALLS;
    this.calls.set(call, open);
    // One the agent gave up on has no use for an answer.
    const waits = () => this.calls.get(call) === open && !open.answering;
    const answer = (outcome: Extract<CommandBody, { type: "tool_answer" }>["outcome"]) => {
      if (!waits()) return;
      open.answering = true;
      this.send({ type: "tool_answer", call, outcome });
    };
    const { signal } = open.control;
    try {
      if (full) throw new Error("too many tool calls are running on this machine");
      const tools = this.tools.get(server);
      if (!tools) throw new Error("these tools aren't served any more");
      const run = () =>
        tools.handler({
          ...context,
          signal,
          notify: async (method, params) => {
            if (waits()) this.send({ type: "tool_notify", call, method, ...(params !== undefined && { params }) });
          },
        });
      const { host } = this;
      const onceAnswered = (told: () => void) => void open.answered.push(told);
      answer(await asCall({ id: callId(host, call), host, params: context.params, signal, onceAnswered }, run));
    } catch (e) {
      answer(e instanceof McpProtocolError ? { error: e.toMcpError() } : { failed: toWire(e) });
    }
  }
}
