import { Hono } from "hono";
import { z } from "zod";
import { withQuery } from "../http";
import type { LoadMonitor, Owners } from "./load";

/** What the task manager reads: the machine's load, and who owns which processes. */
export type System = { monitor: LoadMonitor; owners: () => Promise<Owners> };

/** GET /api/system: the machine's CPU and memory; with `?programs`, its programs too (see LoadMonitor). */
export const systemRoutes = ({ monitor, owners }: System) =>
  new Hono().get("/", withQuery(z.object({ programs: z.string().optional() })), async (c) =>
    c.json(await monitor.load(c.var.query.programs === undefined ? undefined : await owners())),
  );
