import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { type WebSocket, WebSocketServer } from "ws";
import { takeLock } from "../../lock";
import type { Holder } from "./holder";
import { SECRET, SOCKET } from "./places";
import type { Attached, Attachment, HolderMessage, ToHolder } from "./protocol";

/**
 * Lets a server attach to `holder` through a unix socket in `folder` (./remote.ts), one at a time: the connection is
 * the attachment, and closing it lets go. Whoever attaches can do all an agent can and answer what it asks, so both the
 * folder and the secret in it are the owner's alone.
 */
export async function serveHolder(holder: Holder, folder: string): Promise<{ close(): Promise<void> }> {
  ownerOnly(folder);
  // A second one would take the socket from the first, which would go on with its agents, reached by nobody.
  const unlock = takeLock(folder, "holder");
  if (!unlock) throw new Error("what runs the agents is already running here");
  const secret = randomBytes(32).toString("base64url");
  const [socketFile, secretFile] = [join(folder, SOCKET), join(folder, SECRET)];
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 0 });
  const server = createServer((_, res) => res.writeHead(404).end());
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    if (!allowed(req, secret)) return refuse(socket, "401 Unauthorized");
    void attach(holder, sockets, req, socket, head);
  });
  // Ones a crash left: the socket would refuse the bind.
  for (const file of [socketFile, secretFile]) rmSync(file, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // Created owner-only from the start, with no window under a looser umask.
    const umask = process.umask(0o177);
    server.listen(socketFile, () => {
      chmodSync(socketFile, 0o600);
      resolve();
    });
    process.umask(umask);
  });
  writeFileSync(secretFile, secret, { mode: 0o600, flag: "wx" });
  return {
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          unlock();
          resolve();
        });
        for (const ws of sockets.clients) ws.terminate();
        server.closeAllConnections();
      }),
  };
}

async function attach(holder: Holder, sockets: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer) {
  let ws: WebSocket | undefined;
  const early: HolderMessage[] = [];
  const say = (message: Attached | HolderMessage) => ws?.send(JSON.stringify(message));
  let attachment: Attachment;
  try {
    attachment = await holder.attach(
      (message) => (ws ? say(message) : void early.push(message)),
      undefined,
      () => ws?.bufferedAmount ?? 0,
    );
  } catch {
    return refuse(socket, "409 Conflict");
  }
  const { send, confirm, detach, ...attached } = attachment;
  // Before anything else, as a connection that's gone already is never upgraded.
  socket.once("close", detach);
  if (socket.destroyed) return detach();
  sockets.handleUpgrade(req, socket, head, (connected) => {
    ws = connected;
    say(attached);
    for (const message of early) say(message);
    connected.on("error", (e) => console.error("agents: the server's connection:", e));
    connected.on("close", detach);
    connected.on("message", (data) => {
      try {
        const message = JSON.parse(String(data)) as ToHolder;
        if ("command" in message) send(message.command);
        else confirm(message.confirm.session, message.confirm.n);
      } catch (e) {
        console.error("agents: a message of the server's:", e);
      }
    });
  });
}

function allowed(req: IncomingMessage, secret: string): boolean {
  const given = Buffer.from(req.headers.authorization ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

const refuse = (socket: Duplex, status: string) => void socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);

/** Makes the folder, or refuses one that others could have put something in. */
function ownerOnly(folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const is = lstatSync(folder);
  if (!is.isDirectory() || is.uid !== process.getuid?.() || is.mode & 0o077)
    throw new Error(`${folder} isn't its owner's alone`);
}
