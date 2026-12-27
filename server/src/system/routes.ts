import type { SystemReading } from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { isMeatspaceHost, meatspaceHost } from "../agents/off-machine";
import "../auth/middleware";
import { withQuery } from "../http";

/** A machine's load by its host's name, under the names Meatspace has for what's there (../machines/system.ts). */
export type System = (host: string, programs: boolean) => Promise<SystemReading>;

/**
 * GET /api/system: a machine's CPU and memory, this one's unless `?host` says, or why there's none; with `?programs`,
 * its programs too. Another machine's is the user's alone, as agents don't look into other machines.
 */
export const systemRoutes = (read: System) =>
  new Hono().get(
    "/",
    withQuery(z.object({ programs: z.string().optional(), host: z.string().max(100).optional() })),
    async (c) => {
      const { host = meatspaceHost(), programs } = c.var.query;
      if (!isMeatspaceHost(host) && c.get("agentSession"))
        return c.json({ error: "only the user can look into another machine" }, 403);
      return c.json(await read(host, programs !== undefined));
    },
  );
