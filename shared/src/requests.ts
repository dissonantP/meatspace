import { z } from "zod";
import { SpaceColor, SpaceId } from "./spaces";

/** What a request is called on the tracker: one line in the user's words. */
export const RequestTitle = z.string().trim().min(1, "a request needs a title").max(200);

/** How a request ended, if not by being finished: its space was deleted. */
export const RequestEnd = z.literal("space_deleted");
export type RequestEnd = z.infer<typeof RequestEnd>;

/** What a space waits on the user for: something its agent said, or a request, login or restart in Meatspace itself. */
export const TrackerAsk = z.object({
  kind: z.enum(["asked", "permission", "question", "login", "crash"]),
  /** What they have to do or decide, if that's known. */
  text: z.string().optional(),
});
export type TrackerAsk = z.infer<typeof TrackerAsk>;

/** A card on the tracker: a request of the user's, or (without `id`) something of a space's that belongs to none. */
export const TrackerCard = z.object({
  /** Stays the same while it's about the same thing. */
  key: z.string(),
  /** The request's id, for changing it. */
  id: z.string().optional(),
  title: z.string().optional(),
  /** Without `id`: the user's message that waits, or the schedule it's from, for changing that. */
  message: z.object({ id: z.string(), text: z.string() }).optional(),
  schedule: z.string().optional(),
  /** The space the user asked. A finished request outlives it, with `gone`. */
  space: z.object({ id: SpaceId, name: z.string(), color: SpaceColor.optional(), gone: z.boolean().optional() }),
  /** The space it opens, if not that one: where the user is needed. */
  opens: SpaceId.optional(),
  /** Why it's blocked on the user. */
  ask: TrackerAsk.optional(),
  /** Being worked on now, rather than unfinished with nothing running. */
  running: z.boolean().optional(),
  /** Since when it has been like this. */
  since: z.iso.datetime().optional(),
  /** What starts a queued one, and when that's known. */
  starts: z.object({ on: z.enum(["agent_free", "limit_reset", "time"]), at: z.iso.datetime().optional() }).optional(),
  doneAt: z.iso.datetime().optional(),
  end: RequestEnd.optional(),
});
export type TrackerCard = z.infer<typeof TrackerCard>;

/** The user's requests across all spaces (or one's), by how they stand. Each list has the earliest first. */
export const TrackerBoard = z.object({
  blocked: z.array(TrackerCard),
  working: z.array(TrackerCard),
  queued: z.array(TrackerCard),
  /** Finished in the last day, or ever if asked for. */
  done: z.array(TrackerCard),
  /** There are more, finished before that. */
  older: z.boolean(),
});
export type TrackerBoard = z.infer<typeof TrackerBoard>;

/** The user's change to a request: its title, or whether it's done. */
export const ChangeRequest = z.strictObject({ title: RequestTitle.optional(), done: z.boolean().optional() });
export type ChangeRequest = z.infer<typeof ChangeRequest>;
