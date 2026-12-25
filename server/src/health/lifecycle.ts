import { randomUUID } from "node:crypto";

/** This server process: a new `bootId` each start, so the app notices every restart, whether a deploy announced one, and whether one waits for the agents (see RestartWait). */
export const lifecycle = { bootId: randomUUID(), restarting: false, waiting: false };
