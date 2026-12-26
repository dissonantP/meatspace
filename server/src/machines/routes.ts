import type { MachineList } from "@meatspace/shared";
import { Hono } from "hono";
import { usersOnly } from "../auth/middleware";
import type { Machines } from "./machines";

/**
 * Other machines with the Meatspace client, under /api/machines, and `installer`, the script that puts it there. The
 * user's alone. They're added, changed and removed as any host is (agents/host-routes.ts).
 */
export const machineRoutes = (machines: Machines, installer: string) =>
  new Hono().get("/", usersOnly, (c) => c.json({ machines: machines.list(), installer } satisfies MachineList));
