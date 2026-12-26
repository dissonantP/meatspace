import { randomUUID } from "node:crypto";
import type { RestartWaiting } from "@meatspace/shared";

/** This server process: a new `bootId` each start, so the app notices every restart, whether a deploy announced one, and whether one waits for the agents (see RestartWait). */
export const lifecycle: { bootId: string; restarting: boolean; waiting?: RestartWaiting | undefined } = {
  bootId: randomUUID(),
  restarting: false,
};
