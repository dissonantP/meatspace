import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import type { McpServerAcpDeclaration } from "@agentclientprotocol/sdk/unstable";
import { effortOf, modelOf, type RoleFields, type SessionModel } from "@meatspace/shared";
import type { AgentCli, SessionSetup } from "./cli/cli";
import type { HolderClient, ToolsHandler } from "./holder/client";
import {
  type AgentRequest,
  type CommandBody,
  type ExitStatus,
  fromWire,
  type RequestAnswer,
  type SessionEvent,
} from "./holder/protocol";
import { AgentLostError } from "./process";

/** How to start the agent process; `env` replaces ours. */
export type AgentCommand = { command: string; args: string[]; env?: NodeJS.ProcessEnv };

/**
 * An ACP error's message is often just "Internal error"; what actually failed travels in its data.
 * Rethrows the error with that appended.
 */
function explainRequestError(e: unknown): never {
  if (e instanceof acp.RequestError && e.data !== undefined && e.data !== null) {
    const d = e.data as { details?: unknown; message?: unknown };
    const detail = typeof e.data === "string" ? e.data : (d.details ?? d.message ?? JSON.stringify(e.data));
    throw Object.assign(new Error(`${e.message}: ${String(detail)}`), { cause: e });
  }
  throw e;
}

/**
 * This Node with an adapter's `script`, as a process named "meatspace-agent" (at most 15 characters): one adapter runs
 * every session of its CLI, so tools like earlyoom have to tell it from any other "node-MainThread". Set from inside, as
 * node names its main thread itself, over --title's.
 */
export const adapterCommand = (script: string): AgentCommand => ({
  command: process.execPath,
  args: ["--import", 'data:text/javascript,process.title="meatspace-agent"', script],
});

/** The pinned claude-agent-acp adapter, run with this Node. It uses the local `claude` login. */
export function claudeAdapterCommand(): AgentCommand {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve("@agentclientprotocol/claude-agent-acp/package.json");
  const pkg: { bin: Record<string, string> } = require(pkgPath);
  const bin = pkg.bin["claude-agent-acp"];
  if (!bin) throw new Error("claude-agent-acp has no claude-agent-acp bin");
  return adapterCommand(join(dirname(pkgPath), bin));
}

/** What the agent says and asks. */
export type RuntimeHandlers = {
  /** Something happened in a session: runs `handle`, which calls the others here for what it brought. */
  event(event: SessionEvent, handle: () => void): void;
  update(notification: acp.SessionNotification): void;
  /** It waits for the user, until `answer` is called with this `request`. */
  request(sessionId: string, request: string, ask: AgentRequest): void;
  /** That request has its answer, or none if the agent withdrew it. */
  settled(sessionId: string, request: string, answer?: RequestAnswer): void;
  /** The process is gone; every session it hosted is lost. Not called after kill(). */
  exit(exit: AgentExit): void;
};

/**
 * Why an agent process is gone, and how it exited, which settles later than the loss itself: the connection usually
 * closes before the process exits.
 */
export type AgentExit = {
  reason: string;
  status: Promise<ExitStatus>;
  /** It ended with its machine's client, not by itself: its sessions can be loaded again. */
  lost?: boolean;
  /** Its sessions' events of it. */
  events?: SessionEvent[];
};

/** A role a session runs as: its prompt, model and tools, as they were when the session started. */
export type SessionRole = RoleFields & { id: string };

/** What a session is started or loaded with; its tools are served as long as it's loaded. */
export type SessionStart = Omit<SessionSetup, "tools"> & { tools?: ToolsHandler | undefined };

/** How a prompt's turn ended. */
export type PromptEnd = { stopReason: acp.StopReason } | { error: Error };

/** The agent refused a role's model, e.g. one it doesn't offer. */
export class RoleModelError extends Error {}

/**
 * One running adapter of an agent CLI, hosting any number of sessions, as the server uses it: through the holder that
 * runs it (./holder), in Meatspace's own terms, which ./cli puts into the CLI's and back.
 */
export class Runtime {
  /** Why it takes nothing any more. */
  private failure: Error | undefined;
  /** The tools served to each session. */
  private readonly served = new Map<string, McpServerAcpDeclaration>();

  private constructor(
    private readonly holder: HolderClient,
    private readonly adapter: string,
    private readonly cli: AgentCli,
  ) {}

  /** Starts the CLI's adapter; fails if it doesn't, or when `signal` aborts (its host removed, the server closing). */
  static async start(
    holder: HolderClient,
    handlers: RuntimeHandlers,
    cli: AgentCli,
    signal?: AbortSignal,
  ): Promise<Runtime> {
    let exited: (status: ExitStatus) => void = () => undefined;
    const status = new Promise<ExitStatus>((resolve) => {
      exited = resolve;
    });
    const { id, started } = holder.startAdapter<acp.InitializeResponse>(
      // None of ACP's file-system or terminal capabilities: the agent uses its own tools.
      { type: "adapter_start", cli: cli.id, clientCapabilities: cli.clientCapabilities },
      {
        event: (event) => handlers.event(event, () => runtime.handle(event, handlers)),
        gone: ({ reason, lost, events }) => {
          runtime.end(lost ? new AgentLostError(reason) : new Error(reason));
          handlers.exit({ reason, status, events, ...(lost && { lost }) });
        },
        exited,
      },
    );
    const runtime = new Runtime(holder, id, cli);
    const stop = () => runtime.kill();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      const { agentCapabilities } = await started;
      if (!agentCapabilities?.loadSession) throw new Error("the agent can't load sessions");
      await cli.check?.((method) => runtime.request({ type: "adapter_request", adapter: id, method, params: {} }));
      return runtime;
    } catch (e) {
      runtime.kill();
      throw e;
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }

  private handle(event: SessionEvent, handlers: RuntimeHandlers) {
    switch (event.type) {
      case "update": {
        const ours = this.cli.update(event.update);
        if (ours) handlers.update(ours);
        return;
      }
      case "request": {
        const { kind, params } = event;
        const ask: AgentRequest =
          kind === "permission"
            ? { kind, params: { ...params, options: this.cli.permissionOptions(params.options) } }
            : { kind, params };
        return handlers.request(event.session, event.request, ask);
      }
      case "answered":
        return handlers.settled(event.session, event.request, event.answer);
      case "withdrawn":
        return handlers.settled(event.session, event.request);
      case "done":
        return this.holder.done(event.command, event.outcome);
    }
  }

  private async request<T>(command: CommandBody): Promise<T> {
    if (this.failure) throw this.failure;
    return this.holder.request<T>(command);
  }

  private in(session: string) {
    return { adapter: this.adapter, session };
  }

  /** A new session, and its modes and models if the agent has any. */
  async newSession(
    setup: SessionStart,
  ): Promise<{ sessionId: string; modes?: acp.SessionModeState; model?: SessionModel; effort?: SessionModel }> {
    const { role } = setup;
    const tools = setup.tools && this.holder.serve(setup.tools);
    let sessionId: string;
    let answer: acp.NewSessionResponse;
    try {
      const params = this.params(setup, tools);
      answer = await this.request<acp.NewSessionResponse>({ type: "start", adapter: this.adapter, params }).catch(
        explainRequestError,
      );
      ({ sessionId } = answer);
    } catch (e) {
      void this.unserve(tools);
      throw e;
    }
    if (tools) this.served.set(sessionId, tools);
    try {
      const set = await this.applyModel(sessionId, role);
      return { sessionId, ...this.offered(answer.modes, answer.configOptions, role), ...set };
    } catch (e) {
      // Never registered, so don't leave it running in the shared process.
      await this.closeSession(sessionId).catch(() => undefined);
      throw e;
    }
  }

  /**
   * Resolves, with the session's modes, once the agent has replayed its history as updates. A
   * role is passed again, since the agent process may be a new one that doesn't know it.
   */
  async loadSession(
    sessionId: string,
    setup: SessionStart,
  ): Promise<{ modes?: acp.SessionModeState; model?: SessionModel; effort?: SessionModel }> {
    const { role } = setup;
    const tools = setup.tools && this.holder.serve(setup.tools);
    let answer: acp.LoadSessionResponse;
    try {
      const params = { sessionId, ...this.params(setup, tools) };
      answer = await this.request<acp.LoadSessionResponse>({ type: "load", adapter: this.adapter, params }).catch(
        explainRequestError,
      );
    } catch (e) {
      void this.unserve(tools);
      throw e;
    }
    if (tools) this.served.set(sessionId, tools);
    const set = await this.applyModel(sessionId, role);
    return { ...this.offered(answer.modes, answer.configOptions, role), ...set };
  }

  private params({ tools: _, ...setup }: SessionStart, tools: McpServerAcpDeclaration | undefined) {
    return {
      cwd: setup.cwd,
      // The stable schema doesn't list `acp` servers yet.
      mcpServers: tools ? [tools as unknown as acp.McpServer] : [],
      ...this.cli.sessionParams({ ...setup, tools: !!tools }),
    };
  }

  /** What a new or loaded session offers, under Meatspace's names. */
  private offered(
    modes: acp.SessionModeState | null | undefined,
    configOptions: acp.SessionConfigOption[] | null | undefined,
    role: SessionRole | undefined,
  ) {
    return { modes: this.cli.modes(modes ?? undefined, role), ...this.optionsOf(configOptions) };
  }

  private optionsOf(configOptions: acp.SessionConfigOption[] | null | undefined) {
    const options = this.cli.configOptions(configOptions);
    return { model: modelOf(options), effort: effortOf(options) };
  }

  /** Closes the session in the agent, which stops its Claude process; loadSession brings it back. */
  async closeSession(sessionId: string): Promise<void> {
    const tools = this.served.get(sessionId);
    this.served.delete(sessionId);
    try {
      await this.request({ type: "close", ...this.in(sessionId) });
    } finally {
      // Only now, as the agent may use them until it's closed.
      await this.unserve(tools);
    }
  }

  private async unserve(tools: McpServerAcpDeclaration | undefined) {
    if (tools) await this.holder.unserve(tools).catch((e) => console.error("agents: closing a session's tools:", e));
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.request({ type: "set_mode", ...this.in(sessionId), modeId: this.cli.agentModeId(modeId) });
  }

  /**
   * The role's model, through the session's `model` option: the adapter would otherwise switch to
   * the user's settings.json model after starting the agent. Fails if the agent doesn't offer it.
   */
  private async applyModel(sessionId: string, role: SessionRole | undefined) {
    const model = this.cli.roleModel(role);
    if (!model) return undefined;
    try {
      return await this.setModel(sessionId, model);
    } catch (e) {
      throw new RoleModelError(`role ${role?.id}: can't use model ${model}: ${(e as Error).message}`);
    }
  }

  /**
   * Switches the session's model (its `model` config option); gives the models as they are after,
   * and the thinking levels, which the new model may offer differently.
   */
  setModel(sessionId: string, value: string) {
    return this.setOption(sessionId, "model", value);
  }

  /** Switches the session's thinking level (its `effort` config option). */
  async setEffort(sessionId: string, value: string): Promise<SessionModel | undefined> {
    return (await this.setOption(sessionId, this.cli.effortId, value)).effort;
  }

  private async setOption(sessionId: string, configId: string, value: string) {
    const { configOptions } = await this.request<acp.SetSessionConfigOptionResponse>({
      type: "set_option",
      ...this.in(sessionId),
      configId,
      value,
    });
    return this.optionsOf(configOptions);
  }

  /** Runs a turn; `done` is called once, within the event of its end. */
  prompt(sessionId: string, prompt: acp.ContentBlock[], done: (end: PromptEnd) => void, id?: string) {
    const { failure } = this;
    if (failure) return queueMicrotask(() => done({ error: failure }));
    const command = { type: "prompt" as const, ...this.in(sessionId), prompt: this.asTaken(sessionId, prompt) };
    this.holder.send({ ...command, ...(id && { id }) }, (outcome) =>
      done(
        "error" in outcome
          ? { error: fromWire(outcome.error) }
          : { stopReason: (outcome.result as acp.PromptResponse).stopReason },
      ),
    );
  }

  /**
   * Sends `prompt` into the turn that's running, through the adapter's `_session/steering` request. Resolves
   * whether it went in: false when no turn is running there (it's a prompt's to send, not a steer's).
   */
  async steer(sessionId: string, prompt: acp.ContentBlock[], id?: string): Promise<boolean> {
    const { outcome } = await this.request<{ outcome: string }>({
      type: "steer",
      ...this.in(sessionId),
      prompt: this.asTaken(sessionId, prompt),
      ...(id && { id }),
    });
    return outcome === "injected";
  }

  private asTaken(sessionId: string, prompt: acp.ContentBlock[]): acp.ContentBlock[] {
    return prompt.map((b) => (b.type === "text" ? { ...b, text: this.cli.promptText(b.text, sessionId) } : b));
  }

  async cancel(sessionId: string): Promise<void> {
    await this.request({ type: "cancel", ...this.in(sessionId) });
  }

  /** Answers what the agent waits on. Only the first answer counts, which `settled` then brings. */
  answer(request: string, answer: RequestAnswer) {
    if (!this.failure) this.holder.send({ type: "answer", request, answer });
  }

  kill() {
    if (this.failure) return;
    this.end(new Error("stopped"));
    this.holder.stopAdapter(this.adapter);
  }

  private end(failure: Error) {
    this.failure ??= failure;
    for (const tools of this.served.values()) void this.unserve(tools);
    this.served.clear();
  }
}
