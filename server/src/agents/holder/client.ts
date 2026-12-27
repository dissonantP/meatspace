import { randomUUID } from "node:crypto";
import type { McpServerAdapter } from "@agentclientprotocol/sdk/experimental/mcp-server";
import { McpProtocolError, type McpServerAcpDeclaration } from "@agentclientprotocol/sdk/unstable";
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

/** The server's end of one machine's holder: gives each of its messages to whoever it's for, and runs the tools. */
export class HolderClient {
  private readonly attachment: Attachment;
  /** The commands that aren't done yet. */
  private readonly waiting = new Map<string, (outcome: Outcome) => void>();
  private readonly adapters = new Map<string, AdapterListener>();
  private readonly tools = new Map<string, ToolsHandler>();
  /** The tool calls that are running. */
  private readonly calls = new Map<string, AbortController>();

  constructor(holder: HolderInterface) {
    this.attachment = holder.attach((message) => this.on(message));
  }

  /** The id of the holder it's attached to. */
  get holder(): string {
    return this.attachment.holder;
  }

  /** Sends a command; `done` is called within the event of its end. Gives the command's id. */
  send(command: CommandBody, done?: (outcome: Outcome) => void): string {
    const id = randomUUID();
    if (done) this.waiting.set(id, done);
    this.attachment.send({ id, ...command });
    return id;
  }

  /** Sends a command and gives its result, or fails with its error. */
  request<T>(command: CommandBody): Promise<T> {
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
      case "tool_call_gone":
        this.calls.get(message.call)?.abort(new Error("the agent doesn't wait for this call any more"));
        this.calls.delete(message.call);
        return;
    }
  }

  /** A command is done; one that was in a session is so by an event, whose listener calls this. */
  done(command: string, outcome: Outcome) {
    const done = this.waiting.get(command);
    this.waiting.delete(command);
    done?.(outcome);
  }

  private async callTool({ call, server, context }: ToolCall) {
    const running = new AbortController();
    this.calls.set(call, running);
    const answer = (outcome: Extract<CommandBody, { type: "tool_answer" }>["outcome"]) => {
      // One the agent gave up on has no use for an answer.
      if (this.calls.delete(call)) this.send({ type: "tool_answer", call, outcome });
    };
    try {
      const tools = this.tools.get(server);
      if (!tools) throw new Error("these tools aren't served any more");
      answer(
        await tools.handler({
          ...context,
          signal: running.signal,
          notify: async (method, params) => {
            if (this.calls.has(call))
              this.send({ type: "tool_notify", call, method, ...(params !== undefined && { params }) });
          },
        }),
      );
    } catch (e) {
      answer(e instanceof McpProtocolError ? { error: e.toMcpError() } : { failed: toWire(e) });
    }
  }
}
