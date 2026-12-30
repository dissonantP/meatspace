import http2 from "node:http2";
import type { Socket } from "node:net";
import { pipeline, Readable, Transform, Writable } from "node:stream";
import { getRequestListener } from "@hono/node-server";
import type { z } from "zod";
import { HostError } from "../agents/host-exec";
import { socketPair } from "./socket-pair";

// After the first two lines (./hello.ts) the connection carries HTTP/2 with the server asking and the client answering.
// The client has no way to ask the server for anything.

/** How much can be on its way before the other side has to answer: Node's own 64 KB makes big files slow over a distance. */
const WINDOW_BYTES = 4 * 1024 * 1024;

/** Node's own 10 MB, in its MB, is less than one big request; past it, every request on the connection fails. */
const SESSION_MB = 256;

/** Why streams end when the connection does: without it Node takes the end for the whole answer. */
const CUT_OFF = http2.constants.NGHTTP2_CANCEL;

/** What an answer read whole may be, and how long it may take: a client may be hacked, and mustn't fill the server's memory. */
export type AnswerLimits = { bytes: number; ms: number };
const SHORT: AnswerLimits = { bytes: 256 * 1024, ms: 15_000 };

/** Both directions to a client, and what ends them at once. */
export type Wire = { input: Readable; output: Writable; end: () => void };

/** A socket whose other end is the wire, for HTTP/2 to run on (see ./socket-pair.ts); either one's end is the other's. */
export async function socketOver({ input, output, end }: Wire): Promise<Socket> {
  const [near, far] = await socketPair();
  const over = () => {
    far.destroy();
    end();
  };
  pipeline(input, far, over);
  pipeline(far, output, over);
  return near;
}

/** How often a quiet connection is pinged. One that says nothing until the next time is dead. */
const PING_MS = 20_000;

/** Calls `end` once the other side has stopped answering, which nothing else would notice for a long time. */
function keepAlive(session: http2.Http2Session, socket: Socket, end: () => void) {
  let heard = -1;
  let waiting = false;
  const timer = setInterval(() => {
    if (session.destroyed) return;
    // Behind a lot of data a ping's answer can be late, and that data is as good a sign.
    if (waiting && socket.bytesRead === heard) return end();
    heard = socket.bytesRead;
    waiting = session.ping(() => {
      waiting = false;
    });
  }, PING_MS);
  session.once("close", () => clearInterval(timer));
}

/**
 * Ends the HTTP/2 session on `socket` with it, before Node does: that closes the open requests one by one, which with a
 * lot still to be sent never returns, and takes the whole process with it.
 */
const endFirst = (socket: Socket, end: () => void) => socket.prependOnceListener("close", end);

/** The machine's client isn't connected, or went away before it answered. */
export class DisconnectedError extends HostError {}

/** The machine's client answered, with an error. */
export class AnswerError extends HostError {
  constructor(
    readonly status: number,
    message: string,
    /** What went wrong, as a word both sides know, if it's anything known. */
    readonly kind?: string,
  ) {
    super(message);
  }
}

/** What another machine says, on one line and without what a terminal would act on. */
export const plain = (text: string) => text.replace(/\p{Cc}+/gu, " ");

/** The `error` in an answer, if that's what it is, and its `kind`. */
function said(text: string): { error?: string; kind?: string } {
  try {
    const { error, kind } = JSON.parse(text);
    if (typeof error !== "string") return {};
    return { error: plain(error.slice(0, 500)), ...(typeof kind === "string" && { kind }) };
  } catch {
    return {};
  }
}

/** An answer's whole text; fails (AnswerError) if the answer is an error, or longer than `most`. `asked` is for the errors. */
export async function readAnswer(res: Response, asked: string, most = SHORT.bytes): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > most) throw new Error(`the machine's answer to ${asked} is too long`);
    parts.push(part);
  }
  const text = Buffer.concat(parts).toString();
  if (res.ok) return text;
  const { error = `the machine answered ${asked} with ${res.status}`, kind } = said(text);
  throw new AnswerError(res.status, error, kind);
}

export type LinkRequest = {
  method?: string;
  body?: string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** It only listens, for as long as there's a connection: it's no reason to keep one. */
  passive?: boolean;
};

/** The server's end: asks the client. */
export class Link {
  readonly closed: Promise<void>;
  private open = 0;

  private constructor(
    private readonly end: () => void,
    private readonly session: http2.ClientHttp2Session,
  ) {
    this.closed = new Promise((resolve) => session.once("close", resolve));
  }

  static async over(wire: Wire): Promise<Link> {
    const socket = await socketOver(wire);
    const session = http2.connect("http://client", {
      createConnection: () => socket,
      settings: { initialWindowSize: WINDOW_BYTES, enablePush: false },
      maxSessionMemory: SESSION_MB,
    });
    session.once("connect", () => session.setLocalWindowSize(WINDOW_BYTES * 4));
    session.on("error", () => undefined);
    endFirst(socket, () => session.destroy(new DisconnectedError("the connection ended"), CUT_OFF));
    const link = new Link(wire.end, session);
    keepAlive(session, socket, () => link.close());
    return link;
  }

  /** Whether a request is under way that does more than listen. */
  get busy(): boolean {
    return this.open > 0;
  }

  close() {
    // The user cut it off: nothing more goes either way, whatever the client does about the close.
    this.session.destroy(new DisconnectedError("the connection ended"), CUT_OFF);
    this.end();
  }

  /** Lets the requests there are finish, for a moment, and closes. */
  async finish() {
    this.session.close();
    const late = setTimeout(() => this.close(), 1000);
    await this.closed;
    clearTimeout(late);
  }

  /** A JSON answer, as `schema` has it, short unless `limits` says otherwise; fails on one that's too long, too slow or anything else. */
  async ask<T>(path: string, schema: z.ZodType<T>, request: LinkRequest = {}, limits = SHORT): Promise<T> {
    const late = AbortSignal.timeout(limits.ms);
    const signal = request.signal ? AbortSignal.any([late, request.signal]) : late;
    try {
      const text = await readAnswer(await this.fetch(path, { ...request, signal }), path, limits.bytes);
      return schema.parse(text ? JSON.parse(text) : undefined);
    } catch (e) {
      if (late.aborted && !request.signal?.aborted) throw new DisconnectedError("the machine took too long to answer");
      throw e;
    }
  }

  /** As the global fetch: the body and the answer's body both stream, and at the same time. */
  async fetch(
    path: string,
    { method = "GET", body, headers = {}, signal, passive }: LinkRequest = {},
  ): Promise<Response> {
    if (this.session.closed || this.session.destroyed)
      throw new DisconnectedError("the machine's client isn't connected");
    signal?.throwIfAborted();
    const source = body === undefined ? undefined : new Response(body);
    const type = source?.headers.get("content-type");
    const req = this.session.request(
      { ":method": method, ":path": path, ...(type && { "content-type": type }), ...headers },
      { endStream: !source },
    );
    if (!passive) {
      this.open++;
      req.once("close", () => this.open--);
    }
    const abort = () => req.close(http2.constants.NGHTTP2_CANCEL);
    signal?.addEventListener("abort", abort, { once: true });
    req.on("close", () => signal?.removeEventListener("abort", abort));
    const answered = new Promise<http2.IncomingHttpHeaders & http2.IncomingHttpStatusHeader>((resolve, reject) => {
      req.once("response", resolve);
      req.on("error", reject);
      req.once("close", () => reject(new DisconnectedError("the machine's client went away before it answered")));
    });
    if (source?.body)
      // Its failure is the request's, which says so above.
      source.body.pipeTo(Writable.toWeb(req)).catch(() => undefined);
    const got = await answered.catch((e) => {
      signal?.throwIfAborted();
      throw e instanceof DisconnectedError || !this.session.destroyed ? e : new DisconnectedError(String(e.message));
    });
    const status = got[":status"] ?? 502;
    const answer = new Headers();
    for (const [k, v] of Object.entries(got))
      if (!k.startsWith(":") && v !== undefined) for (const one of [v].flat()) answer.append(k, String(one));
    const bare = method === "HEAD" || [204, 205, 304].includes(status);
    if (bare) req.resume();
    return new Response(bare ? null : (Readable.toWeb(whole(req)) as ReadableStream), { status, headers: answer });
  }
}

/** The answer's body, failing if it was cut off: Node ends such a stream as if that were all of it. */
function whole(req: http2.ClientHttp2Stream): Readable {
  const body = new Transform({
    transform: (chunk, _, done) => done(null, chunk),
    flush: (done) => done(req.rstCode ? new DisconnectedError("the answer was cut off") : null),
  });
  // Said as what it is, whatever Node calls it: the connection went in the middle.
  req.on("error", (e) => body.destroy(e instanceof DisconnectedError ? e : new DisconnectedError(e.message)));
  // Letting go of the body gives up the request.
  pipeline(req, body, () => undefined);
  return body;
}

/** The client's end: answers with `fetch` until the socket closes. */
export async function answer(socket: Socket, fetch: (req: Request) => Response | Promise<Response>): Promise<void> {
  const closed = new Promise<void>((resolve) => {
    if (socket.destroyed) resolve();
    else socket.once("close", () => resolve());
  });
  const listener = getRequestListener(fetch, { overrideGlobalObjects: false });
  const server = http2.createServer(
    { settings: { initialWindowSize: WINDOW_BYTES }, maxSessionMemory: SESSION_MB },
    listener,
  );
  server.on("session", (session) => {
    session.setLocalWindowSize(WINDOW_BYTES * 4);
    endFirst(socket, () => session.destroy());
    keepAlive(session, socket, () => socket.destroy());
  });
  server.on("sessionError", () => undefined);
  server.emit("connection", socket);
  await closed;
}
