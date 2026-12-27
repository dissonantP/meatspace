import { randomUUID } from "node:crypto";
import type { McpServerAdapter } from "@agentclientprotocol/sdk/experimental/mcp-server";
import { McpProtocolError, type McpServerAcpDeclaration } from "@agentclientprotocol/sdk/unstable";
import { asCall, callId } from "./current-call";
import { AgentLostError } from "./process";
import {
  type Attachment,
  type CommandBody,
  type Done,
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
export type ToolsHandler = Pick<McpServerAdapter, "handler" | "close"> & {
  /** What the agent is told of them: their descriptions and instructions. */
  described?: () => Promise<string>;
};

/** Hears of one adapter. */
export type AdapterListener = {
  event(event: SessionEvent): void;
  gone(why: { reason: string; lost?: true; events: SessionEvent[] }): void;
  exited(status: ExitStatus): void;
};

/**
 * A call that hasn't ended: it's running, or its answer is on its way to the agent. `isTool`: it calls a tool. Others
 * only ask what there is, or listen for changes to it for as long as the session is loaded.
 */
type Call = { isTool: boolean; control: AbortController; answering: boolean; answered: (() => void)[] };

/** How many of one machine's calls may run at a time. */
const MAX_CALLS = 1000;

/** The server's end of one machine's holder: gives each of its messages to whoever it's for, and runs the tools. */
export class HolderClient {
  /** The commands that aren't done yet. */
  private readonly waiting = new Map<string, (outcome: Outcome) => void>();
  private readonly adapters = new Map<string, AdapterListener>();
  private readonly tools = new Map<string, ToolsHandler>();
  private readonly calls = new Map<string, Call>();
  private stopping = false;
  private detached = false;
  /** Why the holder is gone, once it is. */
  private lost: Error | undefined;
  /** What it said while nobody listened yet. */
  private early: HolderMessage[] | undefined = [];

  private constructor(
    /** What was there when it attached. */
    readonly attachment: Attachment,
    readonly host: string,
    private readonly onLost: (() => void) | undefined,
  ) {}

  /**
   * Attaches to a holder. What it says waits until `begin`, so that who takes over what's there can do so first. `lost`
   * is called when the holder ends by itself, before its adapters' listeners hear that they're gone.
   */
  static async attach(holder: HolderInterface, host: string, lost?: () => void): Promise<HolderClient> {
    const before: HolderMessage[] = [];
    let client: HolderClient | undefined;
    let gone = false;
    const attachment = await holder.attach(
      (message) => (client ? client.take(message) : void before.push(message)),
      () => {
        gone = true;
        client?.end();
      },
    );
    client = new HolderClient(attachment, host, lost);
    for (const message of before) client.take(message);
    if (gone) client.end();
    return client;
  }

  /** Runs the tool calls that were open when it attached, and gives on what the holder said since. */
  begin() {
    for (const call of this.attachment.snapshot.calls) void this.callTool(call);
    // What one of them has it say comes after those that wait.
    for (let next = this.early?.shift(); next; next = this.early?.shift()) {
      try {
        this.on(next);
      } catch (e) {
        // The ones after it still count, and so does all that's to come.
        console.error("agents: what the holder said couldn't be handled:", e);
      }
    }
    this.early = undefined;
  }

  /**
   * Lets go of the holder, whose agents go on. What it was sent stays without an answer here, and so does what would be
   * from now on: the next server sees to both.
   */
  detach() {
    if (this.lost) return;
    this.detached = true;
    this.attachment.detach();
  }

  /** Lets go of it for good, and stops what it runs for this server: whoever waits for anything of it fails. */
  leave() {
    if (this.lost || this.detached) return;
    for (const adapter of [...this.adapters.keys()]) this.stopAdapter(adapter);
    this.attachment.detach();
    this.end();
  }

  /** Resolves once the agents have the answers to their tool calls that were given so far, or after `ms`. */
  async answersTaken(ms: number) {
    const taken = [...this.calls.values()].flatMap((call) =>
      call.answering ? [new Promise<void>((resolve) => call.answered.push(resolve))] : [],
    );
    if (taken.length) await Promise.race([Promise.all(taken), new Promise((r) => setTimeout(r, ms).unref())]);
  }

  /** The tool calls that were open when it attached, by the server's ids. */
  get openCalls(): string[] {
    return this.attachment.snapshot.calls.map(({ call }) => callId(this.host, call));
  }

  /** Whether anything between here and the holder isn't done: a command, a tool call or what it said last. */
  get isBusy(): boolean {
    return !!this.early || this.waiting.size > 0 || [...this.calls.values()].some((call) => call.isTool);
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
    if (this.detached) return id;
    const { lost } = this;
    if (lost) {
      if (done) queueMicrotask(() => done({ error: toWire(lost) }));
      return id;
    }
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

  /** From now on `listener` hears of an adapter that was running when it attached. */
  adoptAdapter(adapter: string, listener: AdapterListener) {
    this.adapters.set(adapter, listener);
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

  /** Serves tools under the id that a session which was loaded already knows them by. */
  adoptTools(serverId: string, tools: ToolsHandler): McpServerAcpDeclaration {
    this.tools.set(serverId, tools);
    return { type: "acp", name: "meatspace", serverId };
  }

  /** Ends what `serve` began: its calls get no answer any more. */
  async unserve({ serverId }: McpServerAcpDeclaration): Promise<void> {
    const tools = this.tools.get(serverId);
    this.tools.delete(serverId);
    await tools?.close();
  }

  private take(message: HolderMessage) {
    if (this.early) this.early.push(message);
    else this.on(message);
  }

  /** The holder is gone, and every agent with it. */
  private end() {
    if (this.lost || this.detached) return;
    const lost = new AgentLostError("what runs the agents stopped");
    this.lost = lost;
    this.early = undefined;
    this.onLost?.();
    for (const listener of this.adapters.values()) {
      listener.gone({ reason: lost.message, lost: true, events: [] });
      listener.exited({});
    }
    this.adapters.clear();
    for (const { control } of this.calls.values()) control.abort(lost);
    this.calls.clear();
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    for (const done of waiting) done({ error: toWire(lost) });
  }

  private on(message: HolderMessage) {
    switch (message.type) {
      case "event": {
        const { event } = message;
        const listener = this.adapters.get(event.adapter);
        if (listener) return listener.event(event);
        // Its adapter was stopped.
        this.confirm(event.session, event.n);
        if (event.type === "done") this.done(event);
        return;
      }
      case "done":
        return void this.done(message);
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
        // It says so of one that has no answer yet: nobody waits for that one then.
        if (call && !call.answering) return call.control.abort(new Error("the agent has another answer"));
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

  /**
   * A command is done; one that was in a session is so by an event, whose listener calls this. Gives whether anything
   * here waited for it: nothing does if a server before this one sent it.
   */
  done({ command, outcome }: Omit<Done, "kind">): boolean {
    const done = this.waiting.get(command);
    this.waiting.delete(command);
    done?.(outcome);
    return !!done;
  }

  private async callTool({ call, server, context }: ToolCall) {
    // What isn't a call of a tool changes nothing, and an agent that's starting waits for it.
    if (this.stopping && context.method === "tools/call") return;
    // A second one under its id would take its place, and the limit wouldn't count it.
    if (this.calls.has(call)) return;
    // Not kept either, or a machine that asks on and on would fill the memory.
    if (this.calls.size >= MAX_CALLS) {
      const failed = toWire(new Error("too many tool calls are running on this machine"));
      return void this.send({ type: "tool_answer", call, outcome: { failed } });
    }
    const open: Call = {
      isTool: context.method === "tools/call",
      control: new AbortController(),
      answering: false,
      answered: [],
    };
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
