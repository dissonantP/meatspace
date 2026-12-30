import type { Server } from "node:http";
import { join } from "node:path";
import { Hono } from "hono";
import type { ScriptToken } from "../auth/script-token";
import type { RestartWait } from "../health/restart-wait";
import type { SpaceAgents } from "../spaces/agent";
import { scriptRoutes } from "../spaces/script-routes";
import { listenOwnerSocket } from "./owner-socket";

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
  return listenOwnerSocket(
    scriptSocketPath(configDir),
    new Hono().route("/api", scriptRoutes(token, spaceAgents, restartWait)).fetch,
  );
}
