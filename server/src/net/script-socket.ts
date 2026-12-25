import { chmodSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import type { ScriptToken } from "../auth/script-token";
import type { RestartWait } from "../health/restart-wait";
import type { SpaceAgents } from "../spaces/agent";
import { scriptRoutes } from "../spaces/script-routes";

/** `<config>/script.sock`: where host scripts reach the script route (see scriptRoutes). */
export const scriptSocketPath = (configDir: string) => join(configDir, "script.sock");

/**
 * Serves the script route, and nothing else, on a unix socket only the login user can open (0600, in the private config
 * folder), so a host script needs neither the proxy nor an open TCP port. The bearer token still applies.
 */
export function listenScriptSocket(
  configDir: string,
  token: ScriptToken,
  spaceAgents: SpaceAgents,
  restartWait?: RestartWait,
): Server {
  const path = scriptSocketPath(configDir);
  const server = createServer(
    getRequestListener(new Hono().route("/api", scriptRoutes(token, spaceAgents, restartWait)).fetch),
  );
  // A socket left by a crash would refuse the bind.
  rmSync(path, { force: true });
  // Created owner-only from the start, with no window under a looser umask.
  const umask = process.umask(0o177);
  server.listen(path, () => chmodSync(path, 0o600));
  process.umask(umask);
  // Scripts losing their way in must not take the main server down.
  server.on("error", (e) => console.error(`script socket ${path}:`, e));
  return server;
}
