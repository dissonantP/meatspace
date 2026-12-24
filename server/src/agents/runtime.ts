import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
// MCP-over-ACP, which serves our tools to the agent, is only in the unstable entry point.
import type { McpServerAdapter } from "@agentclientprotocol/sdk/experimental/mcp-server";
import {
  type McpMessageParams,
  McpOverAcpProvider,
  type McpServerRegistration,
} from "@agentclientprotocol/sdk/unstable";
import { effortOf, modelOf, type RoleFields, type SessionModel, type SkillOverrides } from "@meatspace/shared";
import { ASYNC_TASK_METHOD, ASYNC_TASKS_CAPABILITY_META, routeAsyncTasks, sessionNotificationOf } from "./async-tasks";

/**
 * The one place that spawns agent processes and speaks ACP. A Runtime is one ACP agent process
 * (normally the shared claude-agent-acp adapter) hosting any number of sessions, with this
 * server as its client.
 */

/** How to start the agent process. */
export type AgentCommand = { command: string; args: string[] };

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

/** The pinned claude-agent-acp adapter, run with this Node. It uses the local `claude` login. */
export function claudeAdapterCommand(): AgentCommand {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve("@agentclientprotocol/claude-agent-acp/package.json");
  const pkg: { bin: Record<string, string> } = require(pkgPath);
  const bin = pkg.bin["claude-agent-acp"];
  if (!bin) throw new Error("claude-agent-acp has no claude-agent-acp bin");
  return { command: process.execPath, args: [join(dirname(pkgPath), bin)] };
}

/** What the agent asks of us. */
export type RuntimeHandlers = {
  update(notification: acp.SessionNotification): void;
  /** Must settle; `signal` aborts if the agent withdraws the request. */
  requestPermission(request: acp.RequestPermissionRequest, signal: AbortSignal): Promise<acp.RequestPermissionResponse>;
  /** A structured question (we only advertise form mode). Must settle, like requestPermission. */
  createElicitation(request: acp.CreateElicitationRequest, signal: AbortSignal): Promise<acp.CreateElicitationResponse>;
  /** The process is gone; every session it hosted is lost. Not called after kill(). */
  exit(exit: AgentExit): void;
};

/**
 * Why an agent process is gone, and how it exited: its exit code, or the signal that ended it.
 * That settles later than the loss itself, as the connection usually closes before the process exits.
 * A process still running when its connection closed is killed, so its signal is Meatspace's.
 */
export type AgentExit = { reason: string; status: Promise<ExitStatus> };
export type ExitStatus = { exitCode?: number; signal?: string };

/**
 * How long an agent process has to answer initialize. The adapter answers in seconds, over ssh
 * too; a command that hasn't in this long started something that isn't an ACP agent.
 */
const START_TIMEOUT_MS = 30_000;

/** Rejects once `signal` aborts: with "no answer" on a timeout, else with the abort's reason. */
const gaveUp = (signal: AbortSignal) =>
  new Promise<never>((_, reject) =>
    signal.addEventListener(
      "abort",
      () =>
        reject(
          signal.reason instanceof DOMException && signal.reason.name === "TimeoutError"
            ? new Error("the command started, but no agent answered (is it the claude-agent-acp adapter?)")
            : new Error("stopped"),
        ),
      { once: true },
    ),
  );

/** Idle compaction (the adapter's) only runs above this share of a session's context window. */
export const IDLE_COMPACT_SHARE = 0.4;
/** The window assumed for a session whose size isn't known yet (a new one): the 1M window. */
export const DEFAULT_CONTEXT_WINDOW = 1_000_000;

/**
 * `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` for a session with this window: the adapter reads it once, when the
 * session starts, so a later model or window change takes effect at the next load. The adapter floors it at
 * 100k, so a 200k window compacts from 100k (50%), not 80k.
 */
export const idleCompactMinTokens = (windowSize = DEFAULT_CONTEXT_WINDOW) =>
  String(Math.round(windowSize * IDLE_COMPACT_SHARE));

/** A role a session runs as: its prompt, model and tools, as they were when the session started. */
export type SessionRole = RoleFields & { id: string };

/**
 * What the claude-agent-acp adapter is told about a session beyond ACP, as SDK options:
 * - `MEATSPACE=1` in its environment, on any host, so instructions (a CLAUDE.md, skills) can tell
 *   they run inside Meatspace and use its tools rather than a terminal multiplexer's. The adapter
 *   adds it to its own environment. `MEATSTICK=1` goes with it, the name before the rename, which
 *   existing instructions still test for.
 * - its role, if any, as Claude Code's main-thread agent (the SDK's `agent` and `agents` options,
 *   like `claude --agent`), which uses the role's prompt and tools.
 * - `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`: 40% of the session's context window (`windowSize`, if known).
 * - the skill overrides, as the SDK's `settings` option (its flag-settings layer, above the user's
 *   and project's settings), so Meatspace's own config decides which skills a session sees.
 * - `readable` as the SDK's `additionalDirectories`: folders the session may read without asking (the attachments).
 * - with `tools`, a Stop hook calling `turn_stopped`, which tells us a turn Claude Code started itself is over (and a
 *   StopFailure hook, which runs instead when the turn dies on an API error), and
 *   a UserPromptSubmit hook that calls the session's `pending_briefing` tool (an MCP tool hook, so it
 *   needs no network or token, on any host): it fires on every turn, including those Claude Code starts by itself
 *   with no prompt of ours to carry the briefing, and adds what the tool answers as context. It's also given the
 *   prompt, which may be a workflow's `/name`. A SessionStart hook after a compaction calls `after_compaction`,
 *   which tells the session again what it may have lost.
 */
export function sessionMeta(
  role: SessionRole | undefined,
  skillOverrides: SkillOverrides = {},
  tools?: ServedTools,
  windowSize?: number,
  readable?: readonly string[],
) {
  const env = { MEATSPACE: "1", MEATSTICK: "1", CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: idleCompactMinTokens(windowSize) };
  const hooks = tools
    ? {
        UserPromptSubmit: [
          {
            hooks: [
              {
                type: "mcp_tool",
                server: "meatspace",
                tool: "pending_briefing",
                input: { prompt: "${prompt}" },
                timeout: 120,
              },
            ],
          },
        ],
        SessionStart: [
          {
            matcher: "compact",
            hooks: [{ type: "mcp_tool", server: "meatspace", tool: "after_compaction", input: {} }],
          },
        ],
        Stop: [{ hooks: [{ type: "mcp_tool", server: "meatspace", tool: "turn_stopped", input: {} }] }],
        StopFailure: [
          { hooks: [{ type: "mcp_tool", server: "meatspace", tool: "turn_stopped", input: { error: "${error}" } }] },
        ],
      }
    : undefined;
  const dirs = readable?.length ? { additionalDirectories: [...readable] } : {};
  const flags = { ...(Object.keys(skillOverrides).length ? { skillOverrides } : {}), ...(hooks ? { hooks } : {}) };
  const settings = Object.keys(flags).length ? { settings: flags } : {};
  if (!role) return { _meta: { claudeCode: { options: { env, ...dirs, ...settings } } } };
  const definition = {
    description: role.description || role.name,
    prompt: role.prompt,
    ...(role.tools ? { tools: role.tools } : {}),
    ...(role.model ? { model: role.model } : {}),
  };
  return {
    _meta: {
      claudeCode: { options: { env, ...dirs, ...settings, agent: role.id, agents: { [role.id]: definition } } },
    },
  };
}

/** One session's tools (see ../chain/tools.ts): handles their MCP requests, and closes them. */
export type ToolsHandler = Pick<McpServerAdapter, "handler" | "close">;

/** Tools served to the agent for one session. */
export type ServedTools = Pick<McpServerRegistration, "declaration" | "dispose">;

/** The session's MCP servers: its tools, if it has any. The stable schema doesn't list `acp` servers yet. */
const mcpServers = (tools?: ServedTools) => (tools ? [tools.declaration as unknown as acp.McpServer] : []);

/** The agent refused a role's model, e.g. one it doesn't offer. */
export class RoleModelError extends Error {}

export class Runtime {
  private killed = false;

  private constructor(
    private readonly child: ChildProcess,
    private readonly agent: acp.ClientContext,
    private readonly mcp: McpOverAcpProvider,
  ) {}

  /**
   * Starts the agent process and waits for it to answer ACP's initialize. A command that starts
   * something else (a shell, an ssh with no command) never answers: the start gives up after
   * START_TIMEOUT_MS, or when `signal` aborts (its host removed, the server closing).
   */
  static async start(command: AgentCommand, handlers: RuntimeHandlers, signal?: AbortSignal): Promise<Runtime> {
    // Its own process group, so kill() also takes down the Claude processes it starts.
    const child = spawn(command.command, command.args, { stdio: ["pipe", "pipe", "pipe"], detached: true });
    const { stdin, stdout, stderr } = child;
    // Its stderr goes to ours; its last line says why a start failed (e.g. ssh's "Could not resolve hostname").
    let errText = "";
    stderr.on("data", (b: Buffer) => {
      process.stderr.write(b);
      errText = (errText + b.toString()).split("\n").slice(-2).join("\n");
    });
    const lastErr = () => errText.trim().split("\n").at(-1) ?? "";
    // A write to an adapter that has just died is an EPIPE; the exit handler below deals with that
    // agent, and an unhandled stream error would take the whole server down.
    stdin.on("error", () => undefined);
    const mcp = new McpOverAcpProvider();

    const app = acp
      .client({ name: "meatspace" })
      .onNotification(acp.methods.client.session.update, ({ params }) => handlers.update(params))
      // The async task updates, which the stream below sends this way (see ./async-tasks.ts).
      .onNotification(ASYNC_TASK_METHOD, sessionNotificationOf, ({ params }) => handlers.update(params))
      .onRequest(acp.methods.client.session.requestPermission, ({ params, signal }) =>
        handlers.requestPermission(params, signal),
      )
      .onRequest(acp.methods.client.elicitation.create, ({ params, signal }) =>
        handlers.createElicitation(params, signal),
      )
      // The provider checks the envelope itself.
      .onRequest("mcp/message", (params) => params as McpMessageParams, mcp.handleRequest);
    const stream = acp.ndJsonStream(Writable.toWeb(stdin), Readable.toWeb(stdout));
    const connection = app.connect({
      writable: stream.writable,
      readable: stream.readable.pipeThrough(
        new TransformStream({ transform: (m, out) => out.enqueue(routeAsyncTasks(m)) }),
      ),
    });
    const runtime = new Runtime(child, connection.agent, mcp);

    // The process is gone when it exits or when its connection closes, whichever comes first.
    // The connection's signal aborts before its pending requests fail, so the sessions are marked
    // dead before a failed prompt is seen, and nothing (an inbox delivery, say) is sent into it.
    const status = new Promise<ExitStatus>((resolve) => {
      child.once("error", () => resolve({}));
      child.once("exit", (code, signal) => resolve(signal ? { signal } : code !== null ? { exitCode: code } : {}));
    });
    const exited = new Promise<string>((resolve) => {
      child.once("error", (e) => resolve(`agent process failed: ${e.message}`));
      child.once("exit", (code, signal) => resolve(`agent process exited (${signal ?? `code ${code}`})`));
      connection.signal.addEventListener("abort", () => resolve("agent connection closed"), { once: true });
    });
    let gone = false;
    const lost = (reason: string) => {
      if (gone) return;
      gone = true;
      connection.close(new Error(reason));
      if (runtime.killed) return;
      handlers.exit({ reason, status });
      // A process whose connection closed may still be running.
      runtime.kill();
    };
    connection.signal.addEventListener("abort", () => lost("agent connection closed"), { once: true });
    void exited.then(lost);

    try {
      const init = await Promise.race([
        connection.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          // None of ACP's file-system or terminal capabilities: the agent uses its own tools.
          // Form elicitations, so Claude keeps AskUserQuestion (the adapter drops it without them).
          // asyncTasks, backgroundSubagents: Claude Code's own turns, started when background work finishes, are reported (see ./async-tasks.ts).
          clientCapabilities: { elicitation: { form: {} }, _meta: ASYNC_TASKS_CAPABILITY_META },
          clientInfo: { name: "meatspace", version: "0" },
        }),
        exited.then((reason) => Promise.reject(new Error(reason))),
        gaveUp(AbortSignal.any([AbortSignal.timeout(START_TIMEOUT_MS), ...(signal ? [signal] : [])])),
      ]);
      if (!init.agentCapabilities?.loadSession) throw new Error("the agent can't load sessions");
    } catch (e) {
      runtime.kill();
      // What it printed before it went says why better than the connection closing does.
      // Its own exit too: something it left running may still hold the pipe.
      if (!stderr.closed) await Promise.race([once(stderr, "close"), status]);
      throw lastErr() ? new Error(lastErr()) : e;
    }
    return runtime;
  }

  /**
   * Serves MCP tools to the agent over this connection (MCP-over-ACP), under an id of their own
   * that is unguessable and unique to this registration. Pass the declaration to newSession or
   * loadSession: the adapter gives only that session's Claude process the way to call it, so
   * each session's tools act as that session alone. Dispose of it when the session closes.
   */
  serveTools(tools: ToolsHandler): ServedTools {
    const registration = this.mcp.registerServer(this.agent, { name: "meatspace", handler: tools.handler });
    return {
      declaration: registration.declaration,
      // Closing the tools first ends the `subscriptions/listen` request Claude holds open, which
      // the registration's dispose waits for. Its cancel can't be relied on to end it: the adapter
      // doesn't cancel it on session/close, and the MCP SDK's request follows the abort signal only
      // weakly, so after a garbage collection it never ends. Then a wake, which waits for the
      // close, would hang.
      dispose: async () => {
        try {
          await tools.close();
        } finally {
          await registration.dispose();
        }
      },
    };
  }

  /** A new session, and its modes and models if the agent has any. */
  async newSession(
    cwd: string,
    role?: SessionRole,
    tools?: ServedTools,
    skillOverrides?: SkillOverrides,
    windowSize?: number,
    readable?: readonly string[],
  ): Promise<{ sessionId: string; modes?: acp.SessionModeState; model?: SessionModel; effort?: SessionModel }> {
    const { sessionId, modes, configOptions } = await this.agent
      .request(acp.methods.agent.session.new, {
        cwd,
        mcpServers: mcpServers(tools),
        ...sessionMeta(role, skillOverrides, tools, windowSize, readable),
      })
      .catch(explainRequestError);
    try {
      const set = await this.applyModel(sessionId, role);
      const model = set ? set.model : modelOf(configOptions);
      return { sessionId, modes: modes ?? undefined, model, effort: set ? set.effort : effortOf(configOptions) };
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
    cwd: string,
    role?: SessionRole,
    tools?: ServedTools,
    skillOverrides?: SkillOverrides,
    windowSize?: number,
    readable?: readonly string[],
  ): Promise<{ modes?: acp.SessionModeState; model?: SessionModel; effort?: SessionModel }> {
    const res = await this.agent
      .request(acp.methods.agent.session.load, {
        sessionId,
        cwd,
        mcpServers: mcpServers(tools),
        ...sessionMeta(role, skillOverrides, tools, windowSize, readable),
      })
      .catch(explainRequestError);
    const set = await this.applyModel(sessionId, role);
    return {
      modes: res.modes ?? undefined,
      model: set ? set.model : modelOf(res.configOptions),
      effort: set ? set.effort : effortOf(res.configOptions),
    };
  }

  /** Closes the session in the agent, which stops its Claude process; loadSession brings it back. */
  async closeSession(sessionId: string): Promise<void> {
    await this.agent.request(acp.methods.agent.session.close, { sessionId });
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.agent.request(acp.methods.agent.session.setMode, { sessionId, modeId });
  }

  /**
   * The role's model, through the session's `model` option: the adapter would otherwise switch to
   * the user's settings.json model after starting the agent. Fails if the agent doesn't offer it.
   */
  private async applyModel(sessionId: string, role: SessionRole | undefined) {
    if (!role?.model || role.model === "inherit") return undefined;
    try {
      return await this.setModel(sessionId, role.model);
    } catch (e) {
      throw new RoleModelError(`role ${role.id}: can't use model ${role.model}: ${(e as Error).message}`);
    }
  }

  /**
   * Switches the session's model (its `model` config option); gives the models as they are after,
   * and the thinking levels, which the new model may offer differently.
   */
  async setModel(sessionId: string, value: string) {
    const res = await this.agent.request(acp.methods.agent.session.setConfigOption, {
      sessionId,
      configId: "model",
      value,
    });
    return { model: modelOf(res.configOptions), effort: effortOf(res.configOptions) };
  }

  /** Switches the session's thinking level (its `effort` config option). */
  async setEffort(sessionId: string, value: string): Promise<SessionModel | undefined> {
    const res = await this.agent.request(acp.methods.agent.session.setConfigOption, {
      sessionId,
      configId: "effort",
      value,
    });
    return effortOf(res.configOptions);
  }

  async prompt(sessionId: string, prompt: acp.ContentBlock[]): Promise<acp.StopReason> {
    const res = await this.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt });
    return res.stopReason;
  }

  /**
   * Sends `prompt` into the turn that's running, through the adapter's `_session/steering` request. Resolves
   * whether it went in: false when no turn is running there (it's a prompt's to send, not a steer's).
   */
  async steer(sessionId: string, prompt: acp.ContentBlock[]): Promise<boolean> {
    const res = await this.agent.request<{ outcome: string }>("_session/steering", {
      sessionId,
      prompt,
      _meta: { steering: { idleBehavior: "promptRequired" } },
    });
    return res.outcome === "injected";
  }

  async cancel(sessionId: string): Promise<void> {
    await this.agent.notify(acp.methods.agent.session.cancel, { sessionId });
  }

  kill() {
    if (this.killed) return;
    this.killed = true;
    try {
      if (this.child.pid) process.kill(-this.child.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
}
