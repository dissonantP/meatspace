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

/**
 * What waits on the user: something a space's agent said, their own mark, or a request, login or restart in Meatspace
 * itself. Or a request nothing goes on with by itself: its agent `left` it unfinished though it was started again, the
 * user `stopped` it, or its space has no agent yet (`not_started`). Or what a linked Meatspace's user wrote is no longer
 * acted on (`lapsed`).
 */
export const TrackerAsk = z.object({
  kind: z.enum([
    "asked",
    "marked",
    "permission",
    "question",
    "login",
    "crash",
    "left",
    "stopped",
    "not_started",
    "lapsed",
  ]),
  /** What they have to do or decide, if that's known. For one left unfinished: what its agent said last. */
  text: z.string().optional(),
});
export type TrackerAsk = z.infer<typeof TrackerAsk>;

/**
 * How a request stands, most pressing first: it waits for the user, is worked on now, starts by itself, or waits for the
 * user but was put aside by them. An unfinished one is always one of these.
 */
export const RequestStatus = z.enum(["blocked", "running", "queued", "sleeping", "done"]);
export type RequestStatus = z.infer<typeof RequestStatus>;

const CardSpace = z.object({
  id: SpaceId,
  name: z.string(),
  color: SpaceColor.optional(),
  gone: z.boolean().optional(),
});

/**
 * What starts a queued one, and when that's known: its agent is free, the usage limit resets, a time comes, the request
 * it waits for is done (`task`: its title), its machine is back, its agent's space no longer waits for the user about
 * something else, or it's its turn among those left long ago.
 */
export const TrackerStart = z.object({
  on: z.enum(["agent_free", "limit_reset", "time", "task_done", "machine_back", "asks_answered", "in_turn"]),
  at: z.iso.datetime().optional(),
  task: z.string().optional(),
});
export type TrackerStart = z.infer<typeof TrackerStart>;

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
  /** Since when it has been like this. */
  since: z.iso.datetime().optional(),
  starts: TrackerStart.optional(),
  doneAt: z.iso.datetime().optional(),
  end: RequestEnd.optional(),
  /** The link to the Meatspace a part was handed to: how it stands is what was last heard from there. */
  on: z.string().max(200).optional(),
  /** Its subtasks, in any space, oldest first. */
  get subtasks(): z.ZodOptional<z.ZodArray<typeof TrackerCard>> {
    return z.array(TrackerCard).optional();
  },
});
export type TrackerCard = z.infer<typeof TrackerCard>;

/** The top requests across all spaces (or one's), by how they stand. Each list has the earliest first. */
export const TrackerBoard = z.object({
  blocked: z.array(TrackerCard),
  running: z.array(TrackerCard),
  queued: z.array(TrackerCard),
  /** Blocked ones the user put aside. */
  sleeping: z.array(TrackerCard),
  /** Finished in the last day, or ever if asked for. */
  done: z.array(TrackerCard),
  /** There are more, finished before that. */
  older: z.boolean(),
  /** A linked Meatspace's has more than are taken from one (see LINK_LIMITS.cards): some were left out. */
  cut: z.boolean().optional(),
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
