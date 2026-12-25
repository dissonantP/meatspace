import http2 from "node:http2";
import type { Socket } from "node:net";
import { pipeline, Readable, Transform, Writable } from "node:stream";
import { getRequestListener } from "@hono/node-server";
import { createWebSocketStream, type WebSocket } from "ws";
import type { z } from "zod";
import { closeNow, keepAlive } from "../net/web-sockets";
import { socketPair } from "./socket-pair";

// Once both sides know each other, the WebSocket carries HTTP/2 with the server asking and the client answering,
// though it was the client that connected. The client has no way to ask the server for anything.

/** How much can be on its way before the other side has to answer: Node's own 64 KB makes big files slow over a distance. */
const WINDOW_BYTES = 4 * 1024 * 1024;

/** Node's own 10 MB, in its MB, is less than one big request; past it, every request on the connection fails. */
const SESSION_MB = 256;

/** Why streams end when the connection does: without it Node takes the end for the whole answer. */
const CUT_OFF = http2.constants.NGHTTP2_CANCEL;

/** What a short answer may be, and how long it may take: a client may be hacked, and mustn't fill the server's memory. */
const SHORT_BYTES = 256 * 1024;
const SHORT_MS = 15_000;

/**
 * A socket whose other end is the WebSocket, for HTTP/2 to run on (see ./socket-pair.ts); either one's end is the
 * other's. The WebSocket's messages wait until it's there.
 */
async function socketOver(ws: WebSocket): Promise<Socket> {
  const stream = createWebSocketStream(ws);
  // Its errors: the socket closes after them, which is what counts.
  stream.on("error", () => undefined);
  const [near, far] = await socketPair();
  const end = () => {
    far.destroy();
    stream.destroy();
    ws.terminate();
  };
  pipeline(stream, far, end);
  pipeline(far, stream, end);
  return near;
}

/** The machine's client isn't connected, or went away before it answered. */
export class DisconnectedError extends Error {}

export type LinkRequest = {
  method?: string;
  body?: string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

/** The server's end: asks the client. */
export class Link {
  readonly closed: Promise<void>;

  private constructor(
    private readonly ws: WebSocket,
    private readonly session: http2.ClientHttp2Session,
  ) {
    this.closed = new Promise((resolve) => session.once("close", resolve));
  }

  static async over(ws: WebSocket): Promise<Link> {
    keepAlive(ws);
    const socket = await socketOver(ws);
    const session = http2.connect("http://client", {
      createConnection: () => socket,
      settings: { initialWindowSize: WINDOW_BYTES, enablePush: false },
      maxSessionMemory: SESSION_MB,
    });
    session.once("connect", () => session.setLocalWindowSize(WINDOW_BYTES * 4));
    session.on("error", () => undefined);
    socket.once("close", () => session.destroy(new DisconnectedError("the connection ended"), CUT_OFF));
    return new Link(ws, session);
  }

  close() {
    // The user cut it off: nothing more goes either way, whatever the client does about the close.
    this.session.destroy(new DisconnectedError("the connection ended"), CUT_OFF);
    closeNow(this.ws);
  }

  /** A short JSON answer, as `schema` has it; fails on one that's too long, too slow or anything else. */
  async ask<T>(path: string, schema: z.ZodType<T>, request: LinkRequest = {}): Promise<T> {
    const late = AbortSignal.timeout(SHORT_MS);
    const signal = request.signal ? AbortSignal.any([late, request.signal]) : late;
    const res = await this.fetch(path, { ...request, signal });
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of res.body ?? []) {
      size += part.length;
      if (size > SHORT_BYTES) throw new Error(`the machine's answer to ${path} is too long`);
      parts.push(part);
    }
    if (!res.ok) throw new Error(`the machine answered ${path} with ${res.status}`);
    return schema.parse(JSON.parse(Buffer.concat(parts).toString()));
  }

  /** As the global fetch: the body and the answer's body both stream, and at the same time. */
  async fetch(path: string, { method = "GET", body, headers = {}, signal }: LinkRequest = {}): Promise<Response> {
    if (this.session.destroyed) throw new DisconnectedError("the machine's client isn't connected");
    signal?.throwIfAborted();
    const source = body === undefined ? undefined : new Response(body);
    const type = source?.headers.get("content-type");
    const req = this.session.request(
      { ":method": method, ":path": path, ...(type && { "content-type": type }), ...headers },
      { endStream: !source },
    );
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
  // Letting go of the body gives up the request.
  pipeline(req, body, () => undefined);
  return body;
}

/** The client's end: answers with `fetch` until the socket closes. `onReady`: the server can ask now. */
export async function answer(
  ws: WebSocket,
  fetch: (req: Request) => Response | Promise<Response>,
  onReady: () => void = () => undefined,
): Promise<void> {
  const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
  keepAlive(ws);
  try {
    const listener = getRequestListener(fetch, { overrideGlobalObjects: false });
    const server = http2.createServer(
      { settings: { initialWindowSize: WINDOW_BYTES }, maxSessionMemory: SESSION_MB },
      listener,
    );
    server.on("session", (session) => session.setLocalWindowSize(WINDOW_BYTES * 4));
    server.on("sessionError", () => undefined);
    server.emit("connection", await socketOver(ws));
    onReady();
    await closed;
  } finally {
    ws.terminate();
  }
}
