import { rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";

// One client at a time serves a pairing: two would keep cutting each other off. Whoever listens on the socket in the
// client's folder is it; unlike a pid in a file, that's never left over or some other program's.

const lockFile = (dir: string) => join(dir, "running.sock");

/** Whether a client is running with this folder. */
export const isRunning = (dir: string) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(lockFile(dir));
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

/** Makes this the running client, until the returned function is called; fails if there is one. */
export async function takeLock(dir: string): Promise<() => void> {
  if (await isRunning(dir)) throw new Error("the client is already running here");
  // Left over from one that was killed.
  rmSync(lockFile(dir), { force: true });
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ path: lockFile(dir) }, resolve);
  });
  server.unref();
  return () => server.close();
}
