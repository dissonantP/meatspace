import { once } from "node:events";
import { Readable, Writable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import * as acp from "@agentclientprotocol/sdk";
// MCP-over-ACP, which serves our tools to the agent, is only in the unstable entry point.
import {
  type McpMessageParams,
  McpOverAcpProvider,
  type McpRequestHandler,
  type McpServerAcpDeclaration,
  type McpServerRegistration,
} from "@agentclientprotocol/sdk/unstable";
import { AgentLostError, type AgentProcess } from "./process";
import type { ExitStatus } from "./protocol";
import { ASYNC_TASK_METHOD, routeAsyncTasks, sessionNotificationOf } from "./unlisted-updates";

/** What an adapter tells and asks. The requests must settle; `signal` aborts if the agent withdraws one. */
export type AdapterHandlers = {
  update(notification: acp.SessionNotification): void;
  permission(params: acp.RequestPermissionRequest, signal: AbortSignal): Promise<acp.RequestPermissionResponse>;
  question(params: acp.CreateElicitationRequest, signal: AbortSignal): Promise<acp.CreateElicitationResponse>;
  /** The process is gone, and every session it hosted with it. Not called after kill(). */
  gone(reason: string, lost: boolean): void;
  /**
   * How the process ended, after `gone`: the connection usually closes before the process exits. One still running
   * when its connection closed is killed, so its signal is ours.
   */
  exited(status: ExitStatus): void;
  /** Whether more of what it says can be taken now. While it can't, it isn't read, so the agent waits. */
  room(): boolean;
};

/**
 * How long an agent process has to answer initialize. The adapter answers in seconds, over ssh
 * too; a command that hasn't in this long started something that isn't an ACP agent.
 */
const START_TIMEOUT_MS = 30_000;

/** How often it's tried again while there's no room for what an adapter says. */
const ROOM_MS = 200;

/** One running adapter process, and the ACP connection to it. */
export class Adapter {
  private killed = false;
  private isGone = false;
  private lost = false;
  private readonly stopped = new AbortController();
  private readonly mcp = new McpOverAcpProvider();
  private readonly connection: acp.ClientConnection;
  private readonly status: Promise<ExitStatus>;
  private readonly exit: Promise<string>;
  /** The end of what it printed to stderr: the last line says why a start failed (e.g. ssh's "Could not resolve hostname"). */
  private errText = "";

  constructor(
    private readonly child: AgentProcess,
    private readonly handlers: AdapterHandlers,
  ) {
    const { stdin, stdout, stderr } = child;
    stderr.on("data", (b: Buffer) => {
      process.stderr.write(b);
      this.errText = (this.errText + b.toString()).split("\n").slice(-2).join("\n");
    });
    // A write to an adapter that has just died is an EPIPE; `end` deals with that agent, and an
    // unhandled stream error would take the whole program down.
    stdin.on("error", () => undefined);

    const app = acp
      .client({ name: "meatspace" })
      .onNotification(acp.methods.client.session.update, ({ params }) => handlers.update(params))
      // The async task updates, which the stream below sends this way (see ./unlisted-updates.ts).
      .onNotification(ASYNC_TASK_METHOD, sessionNotificationOf, ({ params }) => handlers.update(params))
      .onRequest(acp.methods.client.session.requestPermission, ({ params, signal }) =>
        handlers.permission(params, signal),
      )
      .onRequest(acp.methods.client.elicitation.create, ({ params, signal }) => handlers.question(params, signal))
      // The provider checks the envelope itself.
      .onRequest("mcp/message", (params) => params as McpMessageParams, this.mcp.handleRequest);
    const stream = acp.ndJsonStream(Writable.toWeb(stdin), Readable.toWeb(stdout));
    this.connection = app.connect({
      writable: stream.writable,
      readable: stream.readable.pipeThrough(
        new TransformStream({
          transform: async (m, out) => {
            while (!handlers.room() && !this.killed) await setTimeout(ROOM_MS);
            out.enqueue(routeAsyncTasks(m));
          },
        }),
      ),
    });

    this.status = new Promise((resolve) => {
      child.once("error", () => resolve({}));
      child.once("exit", (code, signal) => resolve(signal ? { signal } : code !== null ? { exitCode: code } : {}));
    });
    this.exit = new Promise((resolve) => {
      child.once("error", (e) => {
        this.lost = e instanceof AgentLostError;
        resolve(this.lost ? e.message : `agent process failed: ${e.message}`);
      });
      child.once("exit", (code, signal) => resolve(`agent process exited (${signal ?? `code ${code}`})`));
      this.connection.signal.addEventListener("abort", () => resolve("agent connection closed"), { once: true });
    });
    // It's gone when it exits or when its connection closes, whichever comes first. The connection's signal aborts
    // before its pending requests fail, so its sessions are known to be dead before a failed prompt is seen, and
    // nothing (an inbox delivery, say) is sent into it.
    this.connection.signal.addEventListener("abort", () => this.end("agent connection closed"), { once: true });
    void this.exit.then((reason) => this.end(reason));
  }

  get agent(): acp.ClientContext {
    return this.connection.agent;
  }

  /**
   * Waits for it to answer ACP's initialize. A command that starts something else (a shell, an ssh with no command)
   * never does: this gives up after START_TIMEOUT_MS, or when it's killed. If it fails, the process is ended.
   */
  async initialize(clientCapabilities: acp.ClientCapabilities): Promise<acp.InitializeResponse> {
    const gaveUp = AbortSignal.any([AbortSignal.timeout(START_TIMEOUT_MS), this.stopped.signal]);
    try {
      return await Promise.race([
        this.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities,
          clientInfo: { name: "meatspace", version: "0" },
        }),
        this.exit.then((reason) => Promise.reject(this.failure(reason))),
        new Promise<never>((_, reject) => {
          const stop = () =>
            reject(
              new Error(
                this.stopped.signal.aborted
                  ? "stopped"
                  : "the command started, but no agent answered (is it the claude-agent-acp adapter?)",
              ),
            );
          if (gaveUp.aborted) stop();
          else gaveUp.addEventListener("abort", stop, { once: true });
        }),
      ]);
    } catch (e) {
      this.kill();
      // What it printed before it went says why better than the connection closing does.
      // Its own exit too: something it left running may still hold the pipe.
      if (!this.child.stderr.closed) await Promise.race([once(this.child.stderr, "close"), this.status]);
      const last = this.errText.trim().split("\n").at(-1);
      throw last ? new Error(last) : e;
    }
  }

  /** Answers the MCP requests to one of the servers that a session is given. */
  serve({ name, serverId }: McpServerAcpDeclaration, handler: McpRequestHandler): McpServerRegistration {
    return this.mcp.registerServer(this.agent, { name, serverId, handler });
  }

  kill() {
    if (this.killed) return;
    this.killed = true;
    this.stopped.abort();
    this.child.stop();
  }

  private failure(reason: string) {
    return this.lost ? new AgentLostError(reason) : new Error(reason);
  }

  private end(reason: string) {
    if (this.isGone) return;
    this.isGone = true;
    if (!this.killed) {
      this.handlers.gone(reason, this.lost);
      void this.status.then((status) => this.handlers.exited(status));
    }
    this.connection.close(this.failure(reason));
    // A process whose connection closed may still be running.
    this.kill();
  }
}
