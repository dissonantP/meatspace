import type { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import { type WebSocket, WebSocketServer } from "ws";
import { viaHttps } from "../auth/session";
import type { TerminalViews } from "../linked/terminal-attach";
import { closeNow, keepAlive, upgradePath } from "../net/web-sockets";
import type { TerminalBackend } from "./backend";

// Copied from herdr's packages/server/src/terminal-socket.ts (the author's own code), adapted to the
// TerminalBackend seam and meatspace's cookie login.
//
// The live terminal over a WebSocket: `GET /api/terminals/<id>/stream` upgrades to a stream. A linked Meatspace's is at
// `/api/linked/<link>/api/terminals/<id>/stream`, the same stream, which this server gets over the link.
//
//   server -> browser   binary messages: the terminal's raw VT output
//   browser -> server   binary messages: raw input bytes, typed as they are
//                       text messages: JSON control, `{"type":"resize","cols":80,"rows":24}`
//
// The app decides who may attach (TerminalSocketGate); this module always refuses a page from
// another origin. The server holds one backend attach per open socket and nothing else: the
// terminal itself lives in the backend. Browser side: web/src/debug/terminals/terminal/terminalConnection.ts.

const PATH = /^\/api\/(?:linked\/([^/]+)\/api\/)?terminals\/([^/]+)\/stream$/u;
/** A browser that stops reading must not make the backend hold unbounded output. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
/** One input message (a paste) at most. */
const MAX_INPUT_BYTES = 1024 * 1024;

export interface ResizeMessage {
  readonly cols: number;
  readonly rows: number;
}

/** A well-formed resize control message, or `null`. */
export function parseResize(text: string): ResizeMessage | null {
  try {
    const value = JSON.parse(text) as { type?: unknown; cols?: unknown; rows?: unknown };
    const { cols, rows } = value;
    if (value.type !== "resize" || typeof cols !== "number" || typeof rows !== "number") return null;
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 1000 || rows > 1000)
      return null;
    return { cols, rows };
  } catch {
    return null;
  }
}

function reject(socket: Duplex, status: string): void {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
}

/** WebSocket close codes the browser tells apart: the terminal ended, or the stream failed. */
export const CLOSE_TERMINAL_ENDED = 4000;
const CLOSE_STREAM_FAILED = 1011;
const CLOSE_TOO_SLOW = 1013;
/** The capped stream lifetime ran out: the browser reconnects at once, so its login is checked again. */
export const CLOSE_LIFETIME = 4001;
/**
 * Someone logged out. The browser treats it as a drop and reconnects after its backoff, not at once:
 * the logging-out browser might not have dropped its cookie yet, and that cookie is still valid.
 */
export const CLOSE_LOGGED_OUT = 4002;

/** Open sockets allowed in all, and on one terminal (each holds a backend attach and buffers). */
const MAX_SOCKETS = 16;
const MAX_SOCKETS_PER_PANE = 4;
/** How long a socket lives before it is closed and the browser reconnects (re-checking its login). */
export const DEFAULT_STREAM_MAX_MS = 15 * 60_000;

function bridge(ws: WebSocket, paneId: string, backend: Pick<TerminalBackend, "attach">, maxMs: number): void {
  keepAlive(ws);
  const stream = backend.attach(paneId, {
    onData: (bytes) => {
      if (ws.readyState !== ws.OPEN) return;
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) ws.close(CLOSE_TOO_SLOW, "client too slow");
      else ws.send(bytes, { binary: true });
    },
    onClose: (reason, ended) => {
      if (ws.readyState === ws.OPEN) ws.close(ended ? CLOSE_TERMINAL_ENDED : CLOSE_STREAM_FAILED, reason.slice(0, 100));
    },
  });
  ws.on("message", (data: Buffer, isBinary: boolean) => {
    if (ws.readyState !== ws.OPEN) return; // closing (e.g. on logout): a client that ignores it can't type on
    if (isBinary) {
      stream.write(data);
      return;
    }
    const resize = parseResize(data.toString("utf8"));
    if (resize !== null) stream.resize(resize.cols, resize.rows);
  });
  const lifetime = setTimeout(() => closeNow(ws, CLOSE_LIFETIME, "stream lifetime"), maxMs);
  const done = () => {
    clearTimeout(lifetime);
    stream.close();
  };
  ws.on("close", done);
  ws.on("error", done);
}

/**
 * The pane id in a terminal socket path, and the link if it's a linked Meatspace's; `null` when the path is not one (or
 * is malformed).
 */
export function paneOf(pathname: string): { link: string | undefined; id: string } | null {
  const match = PATH.exec(pathname);
  if (match === null) return null;
  try {
    const link = match[1] === undefined ? undefined : decodeURIComponent(match[1]);
    return { link, id: decodeURIComponent(match[2] ?? "") };
  } catch {
    return null;
  }
}

export interface TerminalSockets {
  /**
   * End every open terminal socket now (upgraded sockets are not the HTTP server's to close),
   * on a logout; a browser that is still logged in reconnects after its backoff.
   */
  closeAll(): void;
}

/** Whether the Origin is exactly this server's: scheme, host and port. */
function sameOrigin(req: IncomingMessage): boolean {
  const { origin, host } = req.headers;
  if (origin === undefined || host === undefined || host === "") return false;
  const https = viaHttps((req.socket as TLSSocket).encrypted === true, req.headers["x-forwarded-proto"]);
  try {
    // URL normalizes both sides (case, default ports), so only a real difference is refused.
    return new URL(origin).origin === new URL(`${https ? "https" : "http"}://${host}`).origin;
  } catch {
    return false;
  }
}

/** The app's say over terminal sockets. */
export interface TerminalSocketGate {
  /** Whether the request carries a valid login (false is 401). */
  loggedIn(req: IncomingMessage): Promise<boolean>;
}

/** Serve terminal sockets on `server`'s upgrade requests. */
export function attachTerminalSockets(
  server: EventEmitter,
  backend: TerminalBackend,
  gate: TerminalSocketGate,
  streamMaxMs = DEFAULT_STREAM_MAX_MS,
  /** The terminals of a linked Meatspace (linked/terminal-attach.ts). */
  linked?: (link: string) => TerminalViews,
): TerminalSockets {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_INPUT_BYTES });
  const perPane = new Map<string, number>();
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const path = upgradePath(req);
    if (path === null) return reject(socket, "400 Bad Request");
    if (!PATH.test(path)) return reject(socket, "404 Not Found");
    // A missing Origin is refused too: browsers always send it on a WebSocket.
    if (!sameOrigin(req)) return reject(socket, "403 Forbidden");
    const pane = paneOf(path);
    if (pane === null) return reject(socket, "400 Bad Request");
    const { link, id } = pane;
    const held = link === undefined ? backend : linked?.(link);
    if (!held) return reject(socket, "404 Not Found");
    const key = link === undefined ? id : `${link} ${id}`;
    gate
      .loggedIn(req)
      .then(async (ok) => {
        if (!ok) return reject(socket, "401 Unauthorized");
        if ((await held.get(id)) === null) return reject(socket, "404 Not Found");
        // Again: a password change during the lookup logs this cookie out, and closeAll can't see this socket yet.
        if (!(await gate.loggedIn(req))) return reject(socket, "401 Unauthorized");
        if (sockets.clients.size >= MAX_SOCKETS || (perPane.get(key) ?? 0) >= MAX_SOCKETS_PER_PANE)
          return reject(socket, "503 Service Unavailable");
        sockets.handleUpgrade(req, socket, head, (ws) => {
          perPane.set(key, (perPane.get(key) ?? 0) + 1);
          ws.on("close", () => {
            const left = (perPane.get(key) ?? 1) - 1;
            if (left > 0) perPane.set(key, left);
            else perPane.delete(key);
          });
          bridge(ws, id, held, streamMaxMs);
        });
      })
      .catch(() => reject(socket, "503 Service Unavailable"));
  });
  return {
    closeAll() {
      for (const client of sockets.clients) closeNow(client, CLOSE_LOGGED_OUT, "logged out");
    },
  };
}
