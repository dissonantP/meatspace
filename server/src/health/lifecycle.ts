import { randomUUID } from "node:crypto";

/** This server process: a new `bootId` each start, so the app notices every restart, and whether a deploy announced one. */
export const lifecycle = { bootId: randomUUID(), restarting: false };
