import type { IncomingMessage } from "node:http";
import type { WebSocket } from "ws";

/** The path an upgrade request asks for, as every taker of upgrades must read it, so exactly one of them answers. */
export function upgradePath(req: IncomingMessage): string | null {
  try {
    return new URL(req.url ?? "/", "http://localhost").pathname;
  } catch {
    return null;
  }
}

/** How often an idle socket is pinged; one that misses a pong is dead (a phone that went away, a machine asleep). */
const PING_MS = 20_000;

/** Ends the socket when the other side stops answering, which nothing else would notice for a long time. */
export function keepAlive(ws: WebSocket) {
  let alive = true;
  const heard = () => {
    alive = true;
  };
  ws.on("pong", heard).on("message", heard);
  const timer = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    ws.ping();
  }, PING_MS);
  ws.on("close", () => clearInterval(timer));
}

const CLOSE_GRACE_MS = 5000;

/** Closes the socket, and cuts it off if the other side ignores that. */
export function closeNow(ws: WebSocket, code?: number, reason?: string) {
  ws.close(code, reason);
  setTimeout(() => ws.terminate(), CLOSE_GRACE_MS).unref();
}
