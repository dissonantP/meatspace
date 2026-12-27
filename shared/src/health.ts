import { z } from "zod";
import { SpaceId } from "./spaces";

/** A restart that waits for the agents: until when at most (ms; it builds after that, then restarts), and the spaces still working; none once it's about to go ahead. */
export const RestartWaiting = z.object({
  until: z.number(),
  working: z.array(z.object({ spaceId: SpaceId.optional(), name: z.string() })),
});
export type RestartWaiting = z.infer<typeof RestartWaiting>;

/** `bootId` is new on each server start; `restarting` is set once a deploy has announced a restart, `waiting` while one waits for the agents to finish. `onHold`: nothing starts by itself (the server was started so). */
export const HealthResponse = z.object({
  /** The id of the machine Meatspace runs on, if it isn't `local`. */
  host: z.string().optional(),
  status: z.literal("ok"),
  bootId: z.string(),
  restarting: z.boolean().optional(),
  onHold: z.boolean().optional(),
  // Another build's shape mustn't fail the whole answer: the app sees restarts by the boot id.
  waiting: RestartWaiting.optional().catch(undefined),
});
export type HealthResponse = z.infer<typeof HealthResponse>;
