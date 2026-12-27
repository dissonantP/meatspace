import { randomUUID } from "node:crypto";
import type { AgentCliId } from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { type AgentCommand, type AgentProcess, spawnAgent } from "../agents/holder/process";
import { withQuery } from "../http";
import { type AgentState, type Started, TAKEN_HEADER } from "../machines/agents-api";
import { MOST_UNACKED, Unacked } from "../machines/unacked";
import { CheckedInput, type InputRules, TooLongError } from "./agent-input";
import { AgentSessions } from "./agent-sessions";

/** One agent process here, which outlives the connection it's talked to over. */
class RunningAgent {
  readonly id = randomUUID();
  private readonly output = new Unacked();
  private readonly process: AgentProcess;
  private readonly input: CheckedInput;
  private readonly sessions = new AgentSessions();
  private exit: AgentState["exit"];
  private lastError = "";
  /** Sends output to the server while it's connected, and ends that answer. */
  private reader: { send(chunk: Uint8Array): void; end(): void } | undefined;

  constructor(
    readonly run: string,
    readonly cli: AgentCliId,
    command: AgentCommand,
    rules: InputRules,
  ) {
    this.process = spawnAgent(command);
    const { stdin, stdout, stderr } = this.process;
    // A write to a process that has just gone; its exit says so.
    stdin.on("error", () => undefined);
    this.input = new CheckedInput(rules, stdin, (answer) => this.give(answer), this.sessions);
    stdout.on("data", (chunk: Buffer) => {
      this.sessions.said(chunk);
      this.give(chunk);
    });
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
    return this.input.taken;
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
    return new Response(body, { headers: { [TAKEN_HEADER]: String(this.input.taken) } });
  }

  private async take(input: ReadableStream<Uint8Array>, current: () => boolean) {
    try {
      for await (const chunk of input) {
        // Once another connection has taken over, what's left on this one comes again there.
        if (!current()) return;
        await this.input.write(chunk);
      }
    } catch (e) {
      // Otherwise the connection went, and the next one goes on from what was taken.
      if (!(e instanceof TooLongError)) return;
      this.lastError = e.message;
      this.stop();
    }
  }

  sessionIds() {
    return this.sessions.ids();
  }

  state(): AgentState {
    return { sent: this.output.end, ...(this.exit && { exit: this.exit }) };
  }

  stop() {
    this.process.stop();
  }
}

/** What starts each agent CLI's adapter on this machine, and what the server may ask of it. Never anything the server names. */
export type AgentStarters = Partial<Record<AgentCliId, { command: () => AgentCommand; rules: InputRules }>>;

/**
 * The agents running here for the server, one for each CLI: a new one ends the one before, which the server has lost.
 * Another run of the server doesn't know any of them, so its first start ends them all.
 */
export class Agents {
  private readonly running = new Map<string, RunningAgent>();

  constructor(private readonly starters: AgentStarters) {}

  start(cli: AgentCliId, run: string): Started | undefined {
    const starter = this.starters[cli];
    if (!starter) return undefined;
    for (const agent of this.running.values()) if (agent.run !== run || agent.cli === cli) this.stop(agent.id);
    const agent = new RunningAgent(run, cli, starter.command(), starter.rules);
    this.running.set(agent.id, agent);
    return { id: agent.id };
  }

  get(id: string) {
    return this.running.get(id);
  }

  /** The sessions open in them. */
  sessionIds(): string[] {
    return [...this.running.values()].flatMap((agent) => agent.sessionIds());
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

/** The requests in ../machines/agents-api.ts. */
export const agentRoutes = (agents: Agents) =>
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
