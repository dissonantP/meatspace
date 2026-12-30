import { z } from "zod";
import { RoleId } from "./roles";
import { CronSchedule } from "./schedule";
import { SpaceId } from "./spaces";

/**
 * What a subscription covers: a space and everything under it,
 * every session of a role (wherever it is in the tree), or one session. The watcher's own session
 * is never part of its scope.
 */
export const SubscriptionScope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("space"), spaceId: SpaceId }),
  z.object({ kind: z.literal("role"), roleId: RoleId }),
  z.object({ kind: z.literal("session"), sessionId: z.string().min(1).max(200) }),
]);
export type SubscriptionScope = z.infer<typeof SubscriptionScope>;

/**
 * When the watcher gets its briefing: on top of its next prompt, on a cron schedule, or once this
 * many turns have ended (or crashed) in its scope. The last two put the briefing in the watcher's
 * inbox, where it waits for that prompt.
 */
export const SubscriptionDelivery = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("next_prompt") }),
  z.object({ mode: z.literal("schedule"), schedule: CronSchedule }),
  z.object({ mode: z.literal("threshold"), turns: z.number().int().positive() }),
]);
export type SubscriptionDelivery = z.infer<typeof SubscriptionDelivery>;

export const CreateSubscriptionRequest = z.object({
  /** The session that gets the briefings. */
  watcher: z.string().min(1).max(200),
  scope: SubscriptionScope,
  delivery: SubscriptionDelivery,
});
export type CreateSubscriptionRequest = z.infer<typeof CreateSubscriptionRequest>;

/**
 * A watcher's subscription to briefings on a scope. Each has its own cursor (where it last
 * looked). `builtIn` marks a space agent's subscription to its space's subtree, delivered as the
 * space's "Hear about subspaces" says: it exists while the space has an agent (and doesn't say
 * Never), and can't be removed.
 */
export const Subscription = CreateSubscriptionRequest.extend({
  id: z.string(),
  createdAt: z.iso.datetime(),
  builtIn: z.boolean().optional(),
});
export type Subscription = z.infer<typeof Subscription>;

export const SubscriptionList = z.array(Subscription);
