import { randomUUID } from "node:crypto";
import type { RestartWaiting } from "@meatspace/shared";

/** This server process: a new `bootId` each start, so the app notices every restart, whether a deploy announced one, and whether one waits for the agents (see RestartWait). */
export const lifecycle: {
  bootId: string;
  restarting: boolean;
  waiting?: RestartWaiting | undefined;
  /** It started on hold (see startHold). */
  onHold?: boolean;
  /** The commit it started on, for the update that started it to see (deploy/update.ts). */
  commit?: string | undefined;
} = {
  bootId: randomUUID(),
  restarting: false,
};
