import { z } from "zod";
import { SpaceColor, SpaceId } from "./spaces";

/**
 * What a request is called on the tracker: one line in the user's words. The bounds keep another machine's agent from
 * filling the disk and other agents' context.
 */
export const RequestTitle = z.string().trim().min(1, "it needs some text").max(500);

/** How a request ended, if not by being finished: its space was deleted. */
export const RequestEnd = z.literal("space_deleted");
export type RequestEnd = z.infer<typeof RequestEnd>;

/** What a space waits on the user for: something its agent said, their own mark, or a request, login or restart in Meatspace itself. */
export const TrackerAsk = z.object({
  kind: z.enum(["asked", "marked", "permission", "question", "login", "crash"]),
  /** What they have to do or decide, if that's known. */
  text: z.string().optional(),
});
export type TrackerAsk = z.infer<typeof TrackerAsk>;

/**
 * How a request stands, most pressing first: it waits for the user, is worked on now, starts by itself, waits for the
 * user but was put aside by them, or is unfinished with nothing going on.
 */
export const RequestStatus = z.enum(["blocked", "running", "queued", "sleeping", "open", "done"]);
export type RequestStatus = z.infer<typeof RequestStatus>;

const CardSpace = z.object({
  id: SpaceId,
  name: z.string(),
  color: SpaceColor.optional(),
  gone: z.boolean().optional(),
});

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
  /** The space it belongs to. A finished request outlives it, with `gone`. */
  space: CardSpace,
  /** The space it opens, if not that one: where the user is needed. */
  opens: SpaceId.optional(),
  /** Spaces other than its own that are doing it: working on it or a part of it, or asking the user about it. */
  by: z.array(CardSpace).optional(),
  /** With its subtasks: as the most pressing of them. */
  status: RequestStatus,
  /** Why it's blocked on the user, or was before they put it aside. */
  ask: TrackerAsk.optional(),
  /** All it's blocked on; or else all of it that the user put aside, whatever else goes on in it (see PutAside). */
  asks: z.array(z.string()).optional(),
  /** Open, and its space is at work on something else. */
  elsewhere: z.boolean().optional(),
  /** Since when it has been like this. */
  since: z.iso.datetime().optional(),
  /** What starts a queued one, and when that's known. */
  starts: z.object({ on: z.enum(["agent_free", "limit_reset", "time"]), at: z.iso.datetime().optional() }).optional(),
  doneAt: z.iso.datetime().optional(),
  end: RequestEnd.optional(),
  /** Its subtasks, in any space, oldest first. */
  get subtasks(): z.ZodOptional<z.ZodArray<typeof TrackerCard>> {
    return z.array(TrackerCard).optional();
  },
});
export type TrackerCard = z.infer<typeof TrackerCard>;

/** The top requests across all spaces (or one's), by how they stand. Each list has the earliest first. */
export const TrackerBoard = z.object({
  blocked: z.array(TrackerCard),
  /** Unfinished ones, with those being worked on first. */
  open: z.array(TrackerCard),
  queued: z.array(TrackerCard),
  /** Blocked ones the user put aside. */
  sleeping: z.array(TrackerCard),
  /** Finished in the last day, or ever if asked for. */
  done: z.array(TrackerCard),
  /** There are more, finished before that. */
  older: z.boolean(),
});
export type TrackerBoard = z.infer<typeof TrackerBoard>;

/** A request the user adds to a space, for its agent to get to. */
export const AddRequest = z.strictObject({ space: SpaceId, title: RequestTitle });
export type AddRequest = z.infer<typeof AddRequest>;

/** The user's change to a request: its title, or whether it's done. */
export const ChangeRequest = z.strictObject({ title: RequestTitle.optional(), done: z.boolean().optional() });
export type ChangeRequest = z.infer<typeof ChangeRequest>;

/** The user puts aside exactly these things that wait for them (a card's `asks`), or takes them back. */
export const PutAside = z.strictObject({ asks: z.array(z.string().max(300)).min(1).max(200), aside: z.boolean() });
export type PutAside = z.infer<typeof PutAside>;
