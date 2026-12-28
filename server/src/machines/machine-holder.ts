import { setTimeout } from "node:timers/promises";
import { AgentLostError } from "../agents/holder/process";
import type { Attachment, Command, HolderMessage, SessionEvent, ToHolder } from "../agents/holder/protocol";
import { speaks } from "../agents/holder/versions";
import type { Waiting } from "../agents/holder-update";
import type { AgentsApart } from "../agents/hosts";
import { HOLDER, linesOf } from "./holder-api";
import { Event, Head, Said } from "./holder-says";
import { DisconnectedError, readAnswer } from "./link";
import type { Machines } from "./machines";

/** Before it's attached to again, so one that keeps letting go doesn't keep the server busy. */
const AGAIN_MS = 100;

/** One request to the machine: what's there, what comes after, and a way to say something. */
type Stream = {
  head: Head;
  events: SessionEvent[];
  rest: AsyncIterable<string>;
  say(message: ToHolder): void;
  close(): void;
};

/**
 * What runs the agents of a machine with a client, where that's a process of its own there. To the server it's attached
 * to for as long as that process lives: when the connection drops or the client restarts, this attaches again and makes
 * up for what was missed on either side (see `resync`). Only another process there is an end.
 */
export class MachineHolder implements AgentsApart {
  private current: Attaching | undefined;

  constructor(
    private readonly machines: Machines,
    private readonly machine: string,
  ) {}

  async attach(listener: (message: HolderMessage) => void, lost: () => void): Promise<Attachment> {
    this.current?.detach();
    const attaching = new Attaching(this.machines, this.machine, listener, lost);
    this.current = attaching;
    try {
      return await attaching.start();
    } catch (e) {
      attaching.detach();
      throw e;
    }
  }

  /** Resolves once what was missed while the machine was away is made up for, or it turns out that its agents are gone. */
  async settled(): Promise<void> {
    await this.current?.settled();
  }

  /** The machine says so of itself, and starts the version it has installed once the old one has ended. */
  readonly update: Waiting = {
    since: () => this.current?.updateWaits,
    end: () => end(this.machines, this.machine),
    done: () => undefined,
  };
}

async function end(machines: Machines, machine: string) {
  await readAnswer(await machines.fetch(machine, HOLDER, { method: "DELETE" }), HOLDER);
}

/** A holder keeps some 100 MB of events for the next server at most. */
const MOST_KEPT = 256 * 1024 * 1024;

class Attaching {
  private head: Head | undefined;
  private stream: Stream | undefined;
  private over = false;
  private readonly stopped = new AbortController();
  private waiting: (() => void)[] = [];
  /** The last event of each session that was passed on, and the last the server needs no more. */
  private readonly passed = new Map<string, number>();
  private readonly confirmed = new Map<string, number>();
  /** What was sent and isn't known to have come to anything, in order. */
  private readonly open = new Map<string, Command>();
  private readonly calls = new Set<string>();
  private readonly adapters = new Set<string>();

  constructor(
    private readonly machines: Machines,
    private readonly machine: string,
    private readonly listener: (message: HolderMessage) => void,
    private readonly lost: () => void,
  ) {}

  async start(): Promise<Attachment> {
    const stream = await this.connect();
    const { head, events } = stream;
    if (this.over) {
      stream.close();
      throw new DisconnectedError(`${this.machine}'s agents were let go`);
    }
    this.head = head;
    for (const { adapter, ready } of head.snapshot.adapters) if (ready) this.adapters.add(adapter);
    for (const { call } of head.snapshot.calls) this.calls.add(call);
    for (const { session, n } of events) this.passed.set(session, n);
    this.stream = stream;
    // What it says from now on comes after this resolves.
    setImmediate(() => void this.stay(stream));
    return {
      ...head,
      events,
      // Only a program there could use it.
      packages: "",
      send: (command) => this.send(command),
      confirm: (session, n) => {
        if (this.over) return;
        this.confirmed.set(session, n);
        this.stream?.say({ confirm: { session, n } });
      },
      detach: () => this.detach(),
    };
  }

  get updateWaits(): number | undefined {
    return this.over ? undefined : this.head?.updateWaits;
  }

  detach() {
    if (this.over) return;
    this.finish();
    this.stream?.close();
  }

  async settled() {
    if (!this.over && !this.stream) await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private finish() {
    this.over = true;
    this.stopped.abort();
    this.tellSettled();
  }

  private tellSettled() {
    for (const done of this.waiting.splice(0)) done();
  }

  private send(command: Command) {
    if (this.over) return;
    // How far a tool has got is old news once the connection is back.
    if (command.type !== "tool_notify") this.open.set(command.id, command);
    this.stream?.say({ command });
  }

  /** Hears what it says until that ends, and attaches again, for as long as it's the same one. */
  private async stay(first: Stream) {
    try {
      for (let stream = first; ; ) {
        await this.hear(stream);
        this.stream = undefined;
        stream.close();
        if (this.over) return;
        const next = await this.reconnect();
        if (!next) return;
        if (next.head.holder !== this.head?.holder) {
          next.close();
          break;
        }
        this.resync(next);
        stream = next;
      }
    } catch (e) {
      if (this.over) return;
      console.error(`agents: what runs those on ${this.machine}: ${(e as Error).message}`);
    }
    this.stream = undefined;
    this.finish();
    this.lost();
  }

  private async hear({ rest }: Stream) {
    try {
      for await (const line of rest) {
        if (this.over) return;
        const message = this.read(line);
        if (message) this.pass(message);
      }
    } catch (e) {
      // The connection went, unless it's something the machine shouldn't have sent.
      if (!(e instanceof DisconnectedError) && !this.over) throw e;
    }
  }

  /** What a line says, if it's anything a holder says. */
  private read(line: string): HolderMessage | undefined {
    try {
      return Said.parse(JSON.parse(line));
    } catch {
      console.error(`agents: ${this.machine} said something of its agents that can't be used`);
      return undefined;
    }
  }

  /** Undefined once it was let go. */
  private async reconnect(): Promise<Stream | undefined> {
    const { signal } = this.stopped;
    while (!signal.aborted) {
      try {
        await setTimeout(AGAIN_MS, undefined, { signal });
        await this.machines.whenConnected(this.machine, signal);
        const stream = await this.connect();
        if (!this.over) return stream;
        stream.close();
      } catch (e) {
        if (signal.aborted) return undefined;
        if (!(e instanceof DisconnectedError)) throw e;
      }
    }
    return undefined;
  }

  private pass(message: HolderMessage) {
    switch (message.type) {
      case "event": {
        const { event } = message;
        if (event.n <= (this.passed.get(event.session) ?? 0)) return;
        this.passed.set(event.session, event.n);
        if (event.type === "done") this.open.delete(event.command);
        if (event.type === "answered" || event.type === "withdrawn") this.answered(event.request);
        break;
      }
      case "done": {
        const command = this.open.get(message.command);
        this.open.delete(message.command);
        if (command?.type === "adapter_start" && "result" in message.outcome) this.adapters.add(command.id);
        if (command?.type === "adapter_stop") this.adapters.delete(command.adapter);
        break;
      }
      case "adapter_gone":
        this.adapters.delete(message.adapter);
        for (const { session, n } of message.events) this.passed.set(session, n);
        break;
      case "tool_call":
        this.calls.add(message.call);
        break;
      case "tool_answered":
      case "tool_call_gone":
        this.calls.delete(message.call);
        for (const [id, c] of this.open) if (c.type === "tool_answer" && c.call === message.call) this.open.delete(id);
        break;
    }
    try {
      this.listener(message);
    } catch (e) {
      // The next one still counts.
      console.error(`agents: handling ${message.type} of ${this.machine} failed:`, e);
    }
  }

  /** The request has its answer: ours, or another way. */
  private answered(request: string) {
    for (const [id, c] of this.open) if (c.type === "answer" && c.request === request) this.open.delete(id);
  }

  /**
   * It's attached to again. First comes what it said meanwhile: its events, which it kept, and what's gone from it,
   * which it only said to whoever was attached. Then goes what it may not have got: it does a command once, however
   * often it comes, and says again what one came to. All at once, so nothing new gets in between.
   */
  private resync(stream: Stream) {
    const { head, events } = stream;
    this.head = head;
    const { adapters, sessions, requests, calls } = head.snapshot;
    const dropped = sessions.filter((s) => (s.dropped ?? 0) > (this.passed.get(s.session) ?? 0));
    if (dropped.length) console.error(`agents: some of what ${this.machine} said while it was away is lost`);
    for (const event of events) if (event.type !== "gone") this.pass({ type: "event", event });
    const there = new Set(adapters.map(({ adapter }) => adapter));
    for (const adapter of [...this.adapters]) {
      if (there.has(adapter)) continue;
      const those = events.filter((e) => e.type === "gone" && e.adapter === adapter);
      const why = those.find((e) => e.type === "gone");
      const { reason, lost } = why?.type === "gone" ? why : { reason: "agent process ended" };
      this.pass({ type: "adapter_gone", adapter, reason, ...(lost && { lost }), events: those });
      this.pass({ type: "adapter_exited", adapter, status: {} });
    }
    const waiting = new Set(calls.map(({ call }) => call));
    const answers = new Set([...this.open.values()].flatMap((c) => (c.type === "tool_answer" ? [c.call] : [])));
    for (const call of [...this.calls])
      if (!waiting.has(call) && !answers.has(call)) this.pass({ type: "tool_call_gone", call });
    for (const call of calls) if (!this.calls.has(call.call)) this.pass(call);
    const asked = new Set(requests.map(({ request }) => request));
    // It's at these already.
    const running = new Set(sessions.flatMap((s) => s.running));
    for (const [session, n] of this.confirmed) stream.say({ confirm: { session, n } });
    this.confirmed.clear();
    for (const [id, command] of this.open) {
      if (command.type === "answer" && !asked.has(command.request)) this.open.delete(id);
      else if (!running.has(id)) stream.say({ command });
    }
    this.stream = stream;
    this.tellSettled();
  }

  /** Attaches to what's there now. DisconnectedError if the connection goes; any other means that it can't be. */
  private async connect(): Promise<Stream> {
    const stream = await this.request();
    if (speaks(stream.head.protocol)) return stream;
    // It runs from a version this server can't talk to any more; nothing else would ever end it.
    stream.close();
    await end(this.machines, this.machine);
    const next = await this.request();
    if (speaks(next.head.protocol)) return next;
    next.close();
    throw new AgentLostError(`what runs the agents on ${this.machine} is from another version of Meatspace`);
  }

  private async request(): Promise<Stream> {
    let input!: ReadableStreamDefaultController<Uint8Array>;
    let open = true;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        input = c;
      },
      cancel: () => {
        open = false;
      },
    });
    const close = () => {
      if (open) input.close();
      open = false;
    };
    try {
      const { signal } = this.stopped;
      const res = await this.machines.fetch(this.machine, HOLDER, { method: "POST", body, signal, passive: true });
      if (!res.ok || !res.body) await readAnswer(res, HOLDER);
      const lines = linesOf(res.body as unknown as AsyncIterable<Uint8Array>);
      const line = async () => {
        const { value, done } = await lines.next();
        if (done) throw new DisconnectedError(`${this.machine} let go before it said what's there`);
        return value;
      };
      const head = Head.parse(JSON.parse(await line()));
      const events: SessionEvent[] = [];
      let length = 0;
      for (let i = 0; i < head.events; i++) {
        const said = await line();
        length += said.length;
        if (length > MOST_KEPT) throw new Error(`${this.machine} says more of its agents than any would keep`);
        const event = Event.safeParse(JSON.parse(said)).data;
        if (event) events.push(event);
      }
      const encoder = new TextEncoder();
      const say = (message: ToHolder) => {
        if (open) input.enqueue(encoder.encode(`${JSON.stringify(message)}\n`));
      };
      return { head, events, rest: lines, say, close };
    } catch (e) {
      close();
      throw e;
    }
  }
}
