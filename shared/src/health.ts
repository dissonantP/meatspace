import { z } from "zod";

/** `bootId` is new on each server start; `restarting` is set once a deploy has announced a restart, `waiting` while one waits for the agents to finish. */
export const HealthResponse = z.object({
  status: z.literal("ok"),
  bootId: z.string(),
  restarting: z.boolean().optional(),
  waiting: z.boolean().optional(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;
