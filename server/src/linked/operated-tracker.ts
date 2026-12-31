import {
  AddRequest,
  PutAside,
  TRACKER_GUARDS,
  type TrackerBoard,
  type TrackerCard,
  type TrackerGuard,
} from "@meatspace/shared";
import type { StoredRequest } from "../requests/store";
import { spaceOfAsk } from "../requests/tracker";
import { LinkedError } from "./links";

/**
 * What of this Meatspace's tracker the user at the other end of a link sees and changes: the tasks of the spaces the
 * link shows, but what another link's user wrote.
 */
export type LinkTracker = {
  shows: (space: string) => boolean;
  requests: readonly StoredRequest[];
  /** Whether that's another link than the asking one, which is still there. */
  anothers: (link: string | undefined) => boolean;
};

export const isTrackerGuard = (guard: string | undefined): guard is TrackerGuard =>
  (TRACKER_GUARDS as readonly (string | undefined)[]).includes(guard);

const closed = () => new LinkedError("that space isn't open to you", 403);

type Schema<T> = { safeParse(x: unknown): { success: boolean; data?: T; error?: { issues: { message: string }[] } } };

/** What's wrong with it is said as this Meatspace's own route says it. */
function read<T>(schema: Schema<T>, body: unknown): T {
  const found = schema.safeParse(body);
  if (!found.success) throw new LinkedError(found.error?.issues[0]?.message ?? "that call can't be read", 400);
  return found.data as T;
}

function taskThere(of: LinkTracker, id: string): StoredRequest {
  const task = of.requests.find((r) => r.id === id);
  if (!task || of.anothers(task.link)) throw new LinkedError("that task is no longer there", 404);
  if (!of.shows(task.home)) throw closed();
  return task;
}

/** Whether all the parts of a task, at every level, are ones the link is shown. */
const allShown = (of: LinkTracker, id: string): boolean =>
  of.requests
    .filter((r) => r.parent === id)
    .every((part) => of.shows(part.home) && !of.anothers(part.link) && allShown(of, part.id));

/** Throws unless the link's user may do this. `space`: the one a board is asked of. */
export function guardTracker(
  guard: TrackerGuard,
  of: LinkTracker,
  { request = "" }: Record<string, string>,
  space: string | null,
  body: unknown,
) {
  if (guard === "board" && (space === null || !of.shows(space))) throw closed();
  if (guard === "add-task" && !of.shows(read(AddRequest, body).space)) throw closed();
  if (guard === "aside" && !read(PutAside, body).asks.every((ask) => of.shows(spaceOfAsk(ask)))) throw closed();
  if (guard !== "change-task" && guard !== "remove-task") return;
  const task = taskThere(of, decodeURIComponent(request));
  // Removing it moves or removes its parts.
  if (guard === "remove-task" && !allShown(of, task.id))
    throw new LinkedError("it has parts in spaces you aren't shown: remove it there", 403);
}

export type BoardOf = LinkTracker & {
  /** Whether the space's agent is on a turn another link's words began. */
  anotherTurn: (space: string) => boolean;
  /** Whether a waiting message holds another link's words. */
  anotherMessage: (entry: string) => boolean;
  /** Whether a schedule was written over another link. */
  anotherSchedule: (id: string) => boolean;
};

/** Whether the card is one the link is shown at all. */
function isShown(of: BoardOf, { id, space, message, schedule }: TrackerCard) {
  if (!of.shows(space.id)) return false;
  if (id !== undefined && of.anothers(of.requests.find((r) => r.id === id)?.link)) return false;
  if (message && of.anotherMessage(message.id)) return false;
  return !(schedule !== undefined && of.anotherSchedule(schedule));
}

/**
 * A card without what it says of spaces the link isn't shown, or of a turn with another link. What an agent said last
 * of an unfinished task isn't passed on at all, as whose turn that was isn't kept.
 */
function shownCard(of: BoardOf, card: TrackerCard, titles: Set<string>): TrackerCard {
  // The name of a link a part was handed over is the user's, and of that link alone.
  const { title, opens, ask, asks, by, starts, subtasks, on: _, ...rest } = card;
  const at = opens ?? card.space.id;
  const open = of.shows(at);
  // A card of no task is named after what its space's last turn was told.
  const ofTurn = title !== undefined && !card.id && !card.message && !card.schedule && of.anotherTurn(card.space.id);
  const waited = asks?.filter((a) => of.shows(spaceOfAsk(a)));
  const doing = by?.filter((s) => of.shows(s.id));
  const parts = subtasks?.filter((c) => isShown(of, c)).map((c) => shownCard(of, c, titles));
  return {
    ...rest,
    ...(title !== undefined && !ofTurn && { title }),
    ...(opens && open && { opens }),
    ...(ask && { ask: ask.kind === "left" || !open || of.anotherTurn(at) ? { kind: ask.kind } : ask }),
    ...(waited?.length && { asks: waited }),
    ...(doing?.length && { by: doing }),
    ...(starts && { starts: { ...starts, task: starts.task && titles.has(starts.task) ? starts.task : undefined } }),
    ...(parts?.length && { subtasks: parts }),
  };
}

/** The titles of the cards the link is shown, at every level. */
const titlesOf = (of: BoardOf, cards: TrackerCard[]): string[] =>
  cards
    .filter((c) => isShown(of, c))
    .flatMap((c) => [...(c.title ? [c.title] : []), ...titlesOf(of, c.subtasks ?? [])]);

/** How long a finished task stays on a board without asking for older ones (see requests/board.ts). */
const DONE_MS = 24 * 3600_000;

/**
 * The board of all spaces, asked with every finished task, as if those the link isn't shown weren't there: a part of
 * one in a space that is shown is listed by itself, as on that space's own board. `older`: whether the finished ones
 * from before are asked for; that there are any is said of the shown ones alone.
 */
export function uncovered(board: TrackerBoard, of: BoardOf, older: boolean): TrackerBoard {
  const parts = (cards: TrackerCard[]): TrackerCard[] =>
    cards.flatMap((c) => (isShown(of, c) ? [c] : parts(c.subtasks ?? [])));
  const found = parts([board.blocked, board.running, board.queued, board.sleeping, board.done].flat());
  const recent = new Date(Date.now() - DONE_MS).toISOString();
  const old = (c: TrackerCard) => !!c.doneAt && c.doneAt < recent;
  const listed = (status: TrackerCard["status"]) => found.filter((c) => c.status === status && (older || !old(c)));
  return {
    blocked: listed("blocked"),
    running: listed("running"),
    queued: listed("queued"),
    sleeping: listed("sleeping"),
    // Hoisted ones come from all over it.
    done: listed("done").sort((a, b) => (a.doneAt ?? "").localeCompare(b.doneAt ?? "")),
    older: found.some(old),
  };
}

export function shownBoard({ blocked, running, queued, sleeping, done, older }: TrackerBoard, of: BoardOf) {
  const titles = new Set(titlesOf(of, [blocked, running, queued, sleeping, done].flat()));
  const shown = (cards: TrackerCard[]) => cards.filter((c) => isShown(of, c)).map((c) => shownCard(of, c, titles));
  return {
    blocked: shown(blocked),
    running: shown(running),
    queued: shown(queued),
    sleeping: shown(sleeping),
    done: shown(done),
    older,
  };
}
