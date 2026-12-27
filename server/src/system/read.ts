import type { SystemLoad } from "@meatspace/shared";
import type { LoadMonitor } from "./load";
import { meatspaceOwners, type Running } from "./owners";

/**
 * A machine's load, with its programs when asked: what each machine says of itself, Meatspace's own like any other.
 * Agents and terminals go by what the machine knows them by.
 */
export type ReadLoad = (programs: boolean) => Promise<SystemLoad>;

export const loadReader =
  (monitor: LoadMonitor, running: () => Promise<Running>): ReadLoad =>
  async (programs) =>
    monitor.load(programs ? meatspaceOwners(await running()) : undefined);
