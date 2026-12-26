import { chmodSync, rmSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";

// The socket in the client's folder, which only its account can open, on which the running client is reached. Whoever
// listens on it is the one client running: unlike a pid in a file, that's never left over or some other program's.

const socketFile = (dir: string) => join(dir, "host.sock");

/** Whether a client is running with this folder. */
export const isRunning = (dir: string) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(socketFile(dir));
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

/** Makes this the running client, which gets `onConnection` for each connection, until the returned function is called; fails if there is one. */
export async function listen(dir: string, onConnection: (socket: Socket) => void): Promise<() => void> {
  if (await isRunning(dir)) throw new Error("the client is already running here");
  // Left over from one that was killed.
  rmSync(socketFile(dir), { force: true });
  const server = createServer(onConnection);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ path: socketFile(dir) }, resolve);
  });
  chmodSync(socketFile(dir), 0o600);
  return () => server.close();
}

/**
 * Joins this process's stdin and stdout to the running client, until either ends: what Meatspace starts here, over SSH
 * say. It knows nothing of what passes, and what it leaves goes on.
 */
export function attach(dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketFile(dir));
    socket.once("error", (e: NodeJS.ErrnoException) =>
      reject(
        new Error(
          ["ENOENT", "ECONNREFUSED"].includes(e.code ?? "")
            ? "the Meatspace client isn't running there: meatspace-client status says more"
            : e.message,
        ),
      ),
    );
    socket.once("close", () => resolve());
    process.stdout.on("error", () => socket.destroy());
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
  });
}
