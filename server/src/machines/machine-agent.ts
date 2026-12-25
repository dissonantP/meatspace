import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import type { AgentCliId } from "@meatspace/shared";
import type { AgentProcess } from "../agents/process";
import { AgentLostError } from "../agents/runtime";
import { AgentState, agentPath, Started, TAKEN_HEADER } from "./agents-api";
import { AnswerError, DisconnectedError } from "./link";
import type { Machines } from "./machines";
import { ACK_EVERY, MOST_UNACKED, Unacked } from "./unacked";

/** One message at most: the server puts each together in memory. */
const LONGEST_LINE = 64 * 1024 * 1024;
/** Before its streams are taken up again, so one that keeps ending doesn't keep the server busy. */
const AGAIN_MS = 100;
class TooLongError extends Error {}

type Events = { error: [Error]; exit: [code: number | null, signal: string | null]; settled: [] };

/**
 * An agent process on a machine with a client, as if it ran here. It goes on when the connection drops: what it says
 * meanwhile waits there, what's sent to it waits here, and both go on when the machine is back. Ends with an
 * AgentLostError if the machine comes back without it.
 */
export class MachineAgent extends EventEmitter<Events> implements AgentProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr = new Readable({ read: () => undefined });
  private readonly unsent = new Unacked();
  private received = 0;
  private lineLength = 0;
  private acked = 0;
  private acking = false;
  private id: string | undefined;
  private done = false;
  /** It has ended there, or its client has. */
  private gone = false;
  private readonly stopped = new AbortController();
  /** Sends input on the connection there is now. */
  private writer: ((chunk: Uint8Array) => void) | undefined;
  private roomLeft: (() => void) | undefined;
  private wantsMore: (() => void) | undefined;

  constructor(
    private readonly machines: Machines,
    private readonly machine: string,
    private readonly cli: AgentCliId,
  ) {
    super();
    this.stdin = new Writable({
      write: (chunk: Buffer, _, done) => {
        this.unsent.push(chunk);
        this.writer?.(chunk);
        if (this.unsent.size < MOST_UNACKED) return done();
        this.roomLeft = done;
        void this.ack();
      },
    });
    this.stdout = new Readable({
      read: () => {
        this.wantsMore?.();
        this.wantsMore = undefined;
      },
    });
    void this.run();
  }

  stop() {
    if (this.stopped.signal.aborted) return;
    this.stopped.abort();
    this.end();
    this.finish(() => this.emit("exit", null, "SIGTERM"));
  }

  async settled() {
    // Not events.once(), which fails on "error".
    if (!this.done && !this.writer) await new Promise<void>((resolve) => this.once("settled", resolve));
  }

  /** Ends it there. If that can't be said now, the machine ends it when it's asked for the next one. */
  private end() {
    if (!this.id || this.gone) return;
    this.gone = true;
    void this.machines.fetch(this.machine, this.path(), { method: "DELETE" }).catch(() => undefined);
  }

  private path(action?: "io" | "ack") {
    return agentPath(this.cli, this.id, action);
  }

  private async run() {
    try {
      const start = `${agentPath(this.cli)}?run=${this.machines.run}`;
      this.id = (await this.machines.ask(this.machine, start, Started, { method: "POST" })).id;
      if (this.stopped.signal.aborted) return this.end();
      while (!this.done) {
        await this.stream().catch((e) => {
          if (!(e instanceof DisconnectedError)) throw e;
        });
        if (this.done || (await this.ended())) return;
        await setTimeout(AGAIN_MS);
        await this.machines.whenConnected(this.machine, this.stopped.signal);
      }
    } catch (e) {
      this.gone = e instanceof AgentLostError;
      this.end();
      this.finish(() => this.emit("error", e instanceof Error ? e : new Error(String(e))));
    }
  }

  /** One connection's worth: both streams, from where the last one left them, until either side or the connection ends. */
  private async stream() {
    let input!: ReadableStreamDefaultController<Uint8Array>;
    let open = true;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        input = c;
      },
      // The request went: what's written from now on waits for the next one.
      cancel: () => {
        open = false;
      },
    });
    const send = (chunk: Uint8Array) => {
      if (open) input.enqueue(chunk);
    };
    const res = await this.machines.fetch(this.machine, `${this.path("io")}?received=${this.received}`, {
      method: "POST",
      body,
      signal: this.stopped.signal,
    });
    if (res.status === 404) throw new AgentLostError(`${this.machine}'s client was restarted`);
    if (!res.ok || !res.body) throw new Error(`${this.machine}'s client answered ${res.status}`);
    this.acked = this.received;
    this.taken(res);
    for (const chunk of this.unsent.since(Number(res.headers.get(TAKEN_HEADER)))) send(chunk);
    this.writer = send;
    this.emit("settled");
    try {
      for await (const chunk of res.body) {
        this.received += chunk.length;
        if (this.received - this.acked >= ACK_EVERY) void this.ack();
        const line = chunk.lastIndexOf(10);
        this.lineLength = line < 0 ? this.lineLength + chunk.length : chunk.length - line;
        if (this.lineLength > LONGEST_LINE)
          throw new TooLongError(`${this.machine}'s agent sent a message that's too long`);
        if (!this.stdout.push(chunk)) await this.room();
      }
    } catch (e) {
      if (e instanceof TooLongError) throw e;
      // Otherwise the connection dropped.
    } finally {
      this.writer = undefined;
      if (open) input.close();
      open = false;
    }
  }

  private room() {
    return new Promise<void>((resolve) => {
      this.wantsMore = resolve;
    });
  }

  /** Whether the agent has ended and all it said is here; it's asked only while connected. */
  private async ended(): Promise<boolean> {
    let state: AgentState;
    try {
      state = await this.machines.ask(this.machine, this.path(), AgentState);
    } catch (e) {
      // Not known: the connection dropped, or has gone quiet and is about to.
      if (e instanceof DisconnectedError) return false;
      if (e instanceof AnswerError && e.status === 404)
        throw new AgentLostError(`${this.machine}'s client was restarted`);
      throw e;
    }
    const { exit } = state;
    if (!exit || state.sent > this.received) return false;
    if (exit.error) this.stderr.push(`${exit.error}\n`);
    this.end();
    this.finish(() => this.emit("exit", exit.code, exit.signal));
    return true;
  }

  /** Says what has come, and hears what the client has. One at a time; lost ones are made up for by the next. */
  private async ack() {
    if (this.acking || this.done) return;
    this.acking = true;
    this.acked = this.received;
    try {
      const res = await this.machines.fetch(this.machine, `${this.path("ack")}?received=${this.received}`, {
        method: "POST",
      });
      if (res.ok) this.taken(res);
    } catch {
      // The next connection says it again.
    } finally {
      this.acking = false;
    }
  }

  private taken(res: Response) {
    this.unsent.ack(Number(res.headers.get(TAKEN_HEADER)));
    if (this.unsent.size >= MOST_UNACKED) {
      // It's still working through them.
      void setTimeout(200, undefined, { ref: false }).then(() => this.ack());
      return;
    }
    this.roomLeft?.();
    this.roomLeft = undefined;
  }

  private finish(say: () => void) {
    if (this.done) return;
    this.done = true;
    // Its error and exit come first, as they say why the streams end.
    if (this.listenerCount("error") || this.listenerCount("exit")) say();
    this.stdout.push(null);
    this.stderr.push(null);
    this.stdin.destroy();
    // Once whoever listens has dealt with its end.
    setImmediate(() => this.emit("settled"));
  }
}
