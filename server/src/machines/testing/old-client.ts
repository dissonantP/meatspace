import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Socket } from "node:net";
import type { AgentCliId } from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { type AgentCommand, type AgentProcess, spawnAgent } from "../../agents/holder/process";
import { AgentsInHere } from "../../client/agents";
import { clientApp, clientRecords } from "../../client/app";
import { Commands } from "../../client/commands";
import { keepOwner, loadClientConfig, ownerOf } from "../../client/config";
import { HeldAgents } from "../../client/held-agents";
import { ClientSites } from "../../client/sites";
import { listen } from "../../client/socket";
import { Terminals } from "../../client/terminals";
import { withQuery } from "../../http";
import { type AgentState, type Started, TAKEN_HEADER } from "../agents-api";
import { hearHost, PROTOCOL, sayClient } from "../hello";
import { answer } from "../link";
import { MOST_UNACKED, Unacked } from "../unacked";

// A machine whose client is of release 8, the last that ran the agents itself and that the server is the ACP client of:
// how the server talks to it is tested with this for as long as there may be some. Its agents end with the client and
// with the server's run. What it lets the server do there isn't here: that's what it had checked.

/** One agent process here, which outlives the connection it's talked to over. */
class RunningAgent {
  readonly id = randomUUID();
  private readonly output = new Unacked();
  private readonly process: AgentProcess;
  /** How many bytes of its input were taken. */
  private taken = 0;
  private exit: AgentState["exit"];
  private lastError = "";
  /** Sends output to the server while it's connected, and ends that answer. */
  private reader: { send(chunk: Uint8Array): void; end(): void } | undefined;

  constructor(
    readonly run: string,
    readonly cli: AgentCliId,
    command: AgentCommand,
  ) {
    this.process = spawnAgent(command);
    const { stdin, stdout, stderr } = this.process;
    // A write to a process that has just gone; its exit says so.
    stdin.on("error", () => undefined);
    stdout.on("data", (chunk: Buffer) => this.give(chunk));
    stderr.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
      this.lastError = (this.lastError + chunk).split("\n").slice(-2).join("\n");
    });
    const ended = (exit: NonNullable<AgentState["exit"]>) => {
      if (this.exit) return;
      const error = exit.error ?? this.lastError.trim().split("\n").at(-1);
      this.exit = { ...exit, ...(error && { error }) };
      this.reader?.end();
    };
    this.process.once("error", (e) => ended({ code: null, signal: null, error: e.message }));
    // "exit" can come before its last output is read.
    this.process.once("exit", (code, signal) => {
      // However much waits to be fetched: nothing more comes after this.
      stdout.resume();
      if (stdout.closed) ended({ code, signal });
      else {
        stdout.once("close", () => ended({ code, signal }));
        // Something it left running may hold its output open.
        setTimeout(() => ended({ code, signal }), 1000).unref();
      }
    });
  }

  private give(chunk: Uint8Array) {
    this.output.push(chunk);
    this.reader?.send(chunk);
    if (this.output.size > MOST_UNACKED) this.process.stdout.pause();
  }

  ack(received: number) {
    this.output.ack(received);
    if (this.output.size <= MOST_UNACKED) this.process.stdout.resume();
    return this.taken;
  }

  /** Takes up both streams: `input` from where it was left, and the output from `received` on. The connection before it, if any, is let go. */
  io(received: number, input: ReadableStream<Uint8Array> | null): Response {
    this.ack(received);
    this.reader?.end();
    let mine: typeof this.reader;
    const body = new ReadableStream<Uint8Array>({
      start: (out) => {
        mine = {
          send: (chunk) => out.enqueue(chunk),
          end: () => {
            if (this.reader === mine) this.reader = undefined;
            try {
              out.close();
            } catch {
              // The server let go of it first.
            }
          },
        };
        for (const chunk of this.output.since(received)) out.enqueue(chunk);
        this.reader = mine;
        if (this.exit) mine.end();
      },
      cancel: () => {
        if (this.reader === mine) this.reader = undefined;
      },
    });
    if (input) void this.take(input, () => this.reader === mine);
    return new Response(body, { headers: { [TAKEN_HEADER]: String(this.taken) } });
  }

  private async take(input: ReadableStream<Uint8Array>, current: () => boolean) {
    try {
      for await (const chunk of input) {
        // Once another connection has taken over, what's left on this one comes again there.
        if (!current()) return;
        this.taken += chunk.length;
        if (!this.process.stdin.write(chunk))
          await Promise.race([once(this.process.stdin, "drain"), once(this.process.stdin, "close")]);
      }
    } catch {
      // The connection went, and the next one goes on from what was taken.
    }
  }

  state(): AgentState {
    return { sent: this.output.end, ...(this.exit && { exit: this.exit }) };
  }

  stop() {
    this.process.stop();
  }
}

/** What starts each agent CLI's adapter. */
type Starters = Partial<Record<AgentCliId, () => AgentCommand>>;

/**
 * The agents running here for the server, one for each CLI: a new one ends the one before, which the server has lost.
 * Another run of the server doesn't know any of them, so its first start ends them all.
 */
class Agents {
  private readonly running = new Map<string, RunningAgent>();

  constructor(private readonly starters: Starters) {}

  start(cli: AgentCliId, run: string): Started | undefined {
    const starter = this.starters[cli];
    if (!starter) return undefined;
    for (const agent of this.running.values()) if (agent.run !== run || agent.cli === cli) this.stop(agent.id);
    const agent = new RunningAgent(run, cli, starter());
    this.running.set(agent.id, agent);
    return { id: agent.id };
  }

  get(id: string) {
    return this.running.get(id);
  }

  stop(id: string) {
    this.running.get(id)?.stop();
    this.running.delete(id);
  }

  stopAll() {
    for (const id of [...this.running.keys()]) this.stop(id);
  }
}

const Received = z.object({ received: z.coerce.number().int().min(0) });

/** The requests in ../agents-api.ts. */
const agentRoutes = (agents: Agents) =>
  new Hono<{ Variables: { agent: RunningAgent } }>()
    .onError((e, c) => {
      if (e instanceof RangeError || e instanceof z.ZodError) return c.json({ error: e.message }, 400);
      throw e;
    })
    .delete("/", (c) => {
      agents.stopAll();
      return c.body(null, 204);
    })
    .post("/:cli", withQuery(z.object({ run: z.string().min(1).max(100) })), (c) => {
      const started = agents.start(c.req.param("cli") as AgentCliId, c.var.query.run);
      return started ? c.json(started, 201) : c.json({ error: "this machine's client can't run that agent" }, 404);
    })
    .use("/:cli/:id/*", async (c, next) => {
      const agent = agents.get(c.req.param("id"));
      if (!agent) return c.json({ error: "no such agent" }, 404);
      c.set("agent", agent);
      await next();
    })
    .post("/:cli/:id/io", withQuery(Received), (c) => c.var.agent.io(c.var.query.received, c.req.raw.body))
    .post("/:cli/:id/ack", withQuery(Received), (c) =>
      c.body(null, 204, { [TAKEN_HEADER]: String(c.var.agent.ack(c.var.query.received)) }),
    )
    .get("/:cli/:id", (c) => c.json(c.var.agent.state()))
    .delete("/:cli/:id", (c) => {
      agents.stop(c.var.agent.id);
      return c.body(null, 204);
    });

/** Runs such a client in the folder `dir` until `signal` aborts, as ../../client/run.ts does today's. */
export async function runOldClient(dir: string, { signal, starters }: { signal: AbortSignal; starters: Starters }) {
  const config = loadClientConfig(dir);
  if (!config) throw new Error("not set up");
  const agents = new Agents(starters);
  const terminals = new Terminals();
  const held = new HeldAgents(new AgentsInHere(), { dir, config: () => config, starters: {} });
  const sites = new ClientSites(
    dir,
    () => config,
    () => undefined,
  );
  const today = clientApp(config, {
    held,
    terminals,
    commands: new Commands(),
    records: clientRecords(() => config, dir),
    sites,
    dir,
  });
  const app = new Hono()
    .get("/status", async (c) => {
      const { holdsAgents: _, ...status } = (await (await today.request("/status")).json()) as object & {
        holdsAgents: boolean;
      };
      return c.json({ ...status, release: 8 });
    })
    .all("/holder", (c) => c.json({ error: "not found" }, 404))
    .route("/agents", agentRoutes(agents))
    .route("/", today);
  let used: Socket | undefined;
  const serve = async (socket: Socket) => {
    socket.on("error", () => socket.destroy());
    const owner = ownerOf(dir);
    sayClient(socket, { protocol: PROTOCOL, release: 8, ...(owner && { for: owner }) });
    const host = await hearHost(socket, 30_000);
    if (!host) return;
    if (ownerOf(dir) === undefined) keepOwner(dir, host.id);
    used?.destroy();
    used = socket;
    await answer(socket, app.fetch);
  };
  const close = await listen(dir, (socket) => {
    serve(socket)
      .catch(() => undefined)
      .finally(() => socket.destroy());
  });
  if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
  used?.destroy();
  close();
  agents.stopAll();
}
