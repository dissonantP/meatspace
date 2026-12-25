import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, connect as netConnect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Two real sockets joined to each other. Node's HTTP/2 needs one: over any other stream, a connection that's cut off
 * while it writes fails an assertion inside Node, which ends the whole process. They meet at a path only this user
 * can reach, gone as soon as they have, and the first bytes show that it was us who connected.
 */
export async function socketPair(): Promise<[Socket, Socket]> {
  const dir = mkdtempSync(join(tmpdir(), "ms-"));
  const server = createServer();
  try {
    server.listen(join(dir, "s"));
    await once(server, "listening");
    const near = netConnect(join(dir, "s"));
    near.on("error", () => near.destroy());
    const [far] = (await once(server, "connection")) as [Socket];
    far.on("error", () => far.destroy());
    const token = randomBytes(32);
    near.write(token);
    if (!timingSafeEqual(await firstBytes(far, token.length), token)) {
      near.destroy();
      far.destroy();
      throw new Error("something else connected to a private socket");
    }
    return [near, far];
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The socket's first `length` bytes; what follows them stays to be read. */
async function firstBytes(socket: Socket, length: number): Promise<Buffer> {
  for (;;) {
    const got = socket.read(length) as Buffer | null;
    if (got) return got.length === length ? got : Buffer.alloc(length);
    await Promise.race([once(socket, "readable"), once(socket, "close")]);
    if (socket.destroyed) return Buffer.alloc(length);
  }
}
