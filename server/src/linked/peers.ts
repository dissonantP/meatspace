import { type ChildProcess, spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { LINK_LEVEL } from "@meatspace/shared";
import { endsWithServer } from "../machines/dial";
import { answer, Link, type LinkRequest, plain, socketOver, type Wire } from "../machines/link";
import {
  hearDialer,
  hearServer,
  hearTo,
  LINK_PROTOCOL,
  type LinkRequested,
  type Pipe,
  type Requested,
  sayDialer,
  sayRequested,
  sayServer,
} from "./hello";
import type { Links } from "./links";
import { ANSWER, type Channel } from "./others";
import { canAsk, dialCommand, pinHost } from "./ssh";
import type { LinkRecord } from "./store";

/** How long a pipe gets to be made and the other side to speak. */
const HELLO_MS = 30_000;
/** Between tries, the first and the longest. */
const FIRST_WAIT_MS = 1000;
const LONGEST_WAIT_MS = 30_000;
/** Between tries after SSH refused the key: any more often, and a ban tool there shuts this machine out. */
const REFUSED_WAIT_MS = 180_000;

/** `<config>/peer.sock`: where the command of a link someone dials reaches this server (see linked/serve.ts). */
export const peerSocketPath = (configDir: string) => join(configDir, "peer.sock");

export type PeersOptions = {
  links: Links;
  /** Where each link keeps its key and the host's. */
  folder: (link: string) => string;
  /** What answers the other end of the link, and nothing else. */
  serve: (link: string) => (req: Request) => Response | Promise<Response>;
  /** Takes another Meatspace's request for a link, and says how it stands. */
  request?: (request: LinkRequested) => Requested["state"];
  /** A link has just been connected, so what waits for it can go. */
  up: (link: string) => void;
  onHold?: boolean;
};

type Connection = {
  /** To ask the other end with, once that pipe is there. */
  link?: Link;
  /** Ends each pipe. */
  pipes: Map<Pipe, () => void>;
  stop?: AbortController;
  /** The command it was started with: another one starts it anew. */
  command?: string;
  error?: string;
};

/**
 * The connections of the links of their own: it dials those this side reaches, twice each (see linked/hello.ts), and
 * takes those that come to the peer socket for a link this side accepts.
 */
export class Peers {
  private readonly connections = new Map<string, Connection>();
  private server: Server | undefined;
  private readonly dialers = new Set<ChildProcess>();

  constructor(private readonly opts: PeersOptions) {
    opts.links.on("change", (id) => this.look(id));
    opts.links.on("removed", ({ id }) => this.drop(id));
  }

  /** Listens at `socketPath` for links that are dialled, and dials those of this side's. */
  start(socketPath: string): Server | undefined {
    // A copy started on hold must not take what's the original's.
    if (this.opts.onHold) return undefined;
    rmSync(socketPath, { force: true });
    const server = createServer((socket) => {
      socket.on("error", () => socket.destroy());
      this.accept(socket).catch((e) => {
        console.error(`a link's connection was dropped: ${(e as Error).message}`);
        socket.destroy();
      });
    });
    // Owner-only from the start, as the other sockets are.
    const umask = process.umask(0o177);
    server.listen(socketPath);
    process.umask(umask);
    server.on("error", (e) => console.error(`socket ${socketPath}:`, e));
    this.server = server;
    for (const link of this.opts.links.all()) this.look(link.id);
    return server;
  }

  /** Asks the other end of the link, while it's connected. */
  channel(id: string): Channel | undefined {
    const link = this.connections.get(id)?.link;
    if (!link) return undefined;
    return (path, schema, init, limits) => link.ask(path, schema, init, limits ?? ANSWER);
  }

  /** Calls the other end of the link, with a body and answer that stream, while it's connected. */
  fetcher(id: string): ((path: string, init: LinkRequest) => Promise<Response>) | undefined {
    const link = this.connections.get(id)?.link;
    return link && ((path, init) => link.fetch(path, init));
  }

  /** Why the link isn't connected, if that's known. */
  error(id: string): string | undefined {
    return this.connections.get(id)?.error;
  }

  /** Whether the link has a connection now. */
  connected(id: string): boolean {
    return this.connections.get(id)?.link !== undefined;
  }

  /** Cuts the connections of the link; a dialled one is made again. For tests. */
  cut(id: string) {
    const connection = this.connections.get(id);
    for (const end of connection?.pipes.values() ?? []) end();
  }

  close() {
    this.server?.close();
    for (const id of [...this.connections.keys()]) this.drop(id);
    for (const child of this.dialers) child.kill();
  }

  private drop(id: string) {
    const connection = this.connections.get(id);
    if (!connection) return;
    this.connections.delete(id);
    connection.stop?.abort();
    connection.link?.close();
    for (const end of connection.pipes.values()) end();
  }

  /** Matches the link's connection to what the link says now. */
  private look(id: string) {
    const link = this.opts.links.get(id);
    if (!this.server) return;
    if (!link || !this.opts.links.live(link)) return this.drop(id);
    if (link.way.kind !== "dial") return;
    // Not dialled while the other side hasn't approved it, or couldn't be asked: its key isn't let in there, and the
    // refused logins could get this machine banned.
    // One that has connected was let in since, whatever asking said.
    if (link.way.ask && link.peer === undefined) return this.drop(id);
    const command = JSON.stringify(link.way.command);
    const before = this.connections.get(id);
    if (before?.command === command) return;
    if (before) this.drop(id);
    const connection: Connection = { pipes: new Map(), stop: new AbortController(), command };
    this.connections.set(id, connection);
    void this.stay(id, connection);
  }

  /** Connects, and connects again a little later each time, until it's stopped. */
  private async stay(id: string, connection: Connection) {
    const { signal } = connection.stop as AbortController;
    let wait = FIRST_WAIT_MS;
    while (!signal.aborted) {
      const since = Date.now();
      try {
        await this.dialOnce(id, connection, signal);
        connection.error = "the connection ended";
      } catch (e) {
        connection.error = plain(e instanceof Error ? e.message : String(e)).slice(0, 300);
      }
      if (Date.now() - since > LONGEST_WAIT_MS) wait = FIRST_WAIT_MS;
      const way = this.opts.links.get(id)?.way;
      // Only ssh reaches a machine where a ban tool counts.
      const refused = way?.kind === "dial" && canAsk(way.command) && REFUSED.test(connection.error);
      const next = refused ? REFUSED_WAIT_MS : wait * (0.5 + Math.random() / 2);
      await sleep(next, undefined, { signal }).catch(() => undefined);
      wait = Math.min(wait * 2, LONGEST_WAIT_MS);
    }
  }

  /** Both pipes of one connection, until either ends. */
  private async dialOnce(id: string, connection: Connection, signal: AbortSignal) {
    const record = this.opts.links.must(id);
    const ask = await this.dialPipe(record, "ask", signal);
    let serve: Wire | undefined;
    let link: Link | undefined;
    try {
      connection.pipes.set("ask", ask.end);
      link = await Link.over(ask);
      serve = await this.dialPipe(record, "serve", signal);
      connection.pipes.set("serve", serve.end);
      const socket = await socketOver(serve);
      const served = answer(socket, this.opts.serve(id));
      connection.link = link;
      connection.error = undefined;
      this.opts.up(id);
      await Promise.race([link.closed, served]);
    } finally {
      connection.link = undefined;
      connection.pipes.clear();
      link?.close();
      ask.end();
      serve?.end();
    }
  }

  /** Runs the link's command and says who's calling, once the other side has said it's a Meatspace. */
  private async dialPipe(record: LinkRecord, pipe: Pipe, signal: AbortSignal): Promise<Wire> {
    if (record.way.kind !== "dial") throw new Error("this link isn't dialled from here");
    const folder = this.opts.folder(record.id);
    await pinHost(record.way.command, folder);
    signal.throwIfAborted();
    const [program, ...args] = dialCommand(record.way.command, folder);
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"] });
    const { stdin, stdout, stderr } = child;
    endsWithServer(child);
    this.dialers.add(child);
    child.once("close", () => this.dialers.delete(child));
    let said = "";
    stderr.on("data", (chunk: Buffer) => {
      said = (said + chunk).slice(-2000);
    });
    for (const stream of [stdin, stdout, stderr]) stream.on("error", () => undefined);
    const ended = new Promise<number | null>((resolve) => {
      child.once("error", () => resolve(null));
      child.once("close", resolve);
    });
    const end = () => {
      stdin.destroy();
      stdout.destroy();
      stderr.destroy();
      child.kill();
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    };
    signal.addEventListener("abort", end, { once: true });
    void ended.then(() => signal.removeEventListener("abort", end));
    try {
      const hello = await hearServer(stdout, HELLO_MS);
      signal.throwIfAborted();
      if (!hello) {
        const code = await Promise.race([ended, sleep(3000).then(() => child.exitCode)]);
        if (HOST_KEY_WRONG.test(said)) this.opts.links.hostChanged(record.id);
        throw new Error(whyNot(said, code));
      }
      if (hello.protocol !== LINK_PROTOCOL) {
        // No sync will say its level, so its protocol says which side is behind.
        this.opts.links.heardLevel(record.id, hello.protocol < LINK_PROTOCOL ? 0 : LINK_LEVEL + 1);
        throw new Error("update needed: the other Meatspace speaks another version");
      }
      if (!this.opts.links.pin(record.id, hello.id))
        throw new Error("another Meatspace than before is there: approve it to go on");
      sayDialer(stdin, this.opts.links.self, pipe);
      return { input: stdout, output: stdin, end };
    } catch (e) {
      end();
      throw e;
    }
  }

  /** A connection that came to the peer socket, for a link this side accepts. */
  private async accept(socket: Socket) {
    const to = await hearTo(socket, HELLO_MS);
    if (!to) return void socket.destroy();
    if ("request" in to) {
      if (!this.opts.request) return void socket.destroy();
      sayRequested(socket, this.opts.request(to.request));
      return void socket.end();
    }
    const record = this.opts.links.get(to.link);
    if (!record || record.way.kind !== "accept" || !this.opts.links.live(record))
      throw new Error("there's no link here for this key, or it's off");
    sayServer(socket, this.opts.links.self);
    const dialer = await hearDialer(socket, HELLO_MS);
    if (!dialer) return void socket.destroy();
    if (!this.opts.links.pin(record.id, dialer.id)) throw new Error("another Meatspace than before used this key");
    // The link may have been taken away while it spoke.
    if (this.opts.links.get(record.id) !== record || !this.opts.links.live(record)) return void socket.destroy();
    const connection = this.connections.get(record.id) ?? { pipes: new Map<Pipe, () => void>() };
    this.connections.set(record.id, connection);
    connection.pipes.get(dialer.pipe)?.();
    const end = () => socket.destroy();
    connection.pipes.set(dialer.pipe, end);
    socket.once("close", () => {
      if (connection.pipes.get(dialer.pipe) !== end) return;
      connection.pipes.delete(dialer.pipe);
      // Without both pipes neither side can do its part: the dialer makes them anew.
      for (const other of connection.pipes.values()) other();
    });
    const wire = { input: socket, output: socket, end };
    if (dialer.pipe === "ask") await answer(await socketOver(wire), this.opts.serve(record.id));
    else {
      // The dialer serves this one: here it's asked over.
      const link = await Link.over(wire);
      connection.link = link;
      connection.error = undefined;
      void link.closed.then(() => {
        if (connection.link === link) connection.link = undefined;
      });
      this.opts.up(record.id);
    }
  }
}

/** What ssh says when it doesn't let the key in. */
const REFUSED = /permission denied|too many authentication failures/i;

/** What ssh says of a host whose key isn't the one kept for it. */
const HOST_KEY_WRONG = /host key verification failed|host identification has changed/i;

/** Why there's no connection, as the last thing the command said: ssh says there what went wrong. */
function whyNot(stderr: string, code: number | null): string {
  if (code === 127 || /meatspace-link.*(not found|no such file)/i.test(stderr))
    return "its authorized_keys line isn't in place there";
  const last = stderr
    .split("\n")
    .map((line) => plain(line).trim())
    .findLast(Boolean);
  if (last) return last.slice(0, 300);
  if (code === null) return "no Meatspace answered there";
  // A link that is off, gone or waiting for approval there is closed without a word.
  if (code === 0) return "it closed the connection: the link may be off, removed or waiting for approval there";
  return `the command that reaches it ended with ${code}`;
}
