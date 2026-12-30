import { chmodSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { getRequestListener } from "@hono/node-server";

/** Serves `fetch` on a unix socket at `path` that only the login user can open (0600). */
export function listenOwnerSocket(path: string, fetch: (req: Request) => Response | Promise<Response>): Server {
  const server = createServer(getRequestListener(fetch, { overrideGlobalObjects: false }));
  // A socket left by a crash would refuse the bind.
  rmSync(path, { force: true });
  // Created owner-only from the start, with no window under a looser umask.
  const umask = process.umask(0o177);
  server.listen(path, () => chmodSync(path, 0o600));
  process.umask(umask);
  // Those losing their way in must not take the main server down.
  server.on("error", (e) => console.error(`socket ${path}:`, e));
  return server;
}
