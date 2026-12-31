import type { TrackerBoard, TrackerCard } from "@meatspace/shared";
import { linkedId } from "@meatspace/shared";
import { apiFor, atOther, linkedParts, ownId } from "../linked/address";

// The tracker of a linked Meatspace's space, operated from here: its cards and their spaces are known by both ids as
// that space is, so what's done to one goes there.

/** A space's tasks, or all spaces', with every finished one if `older`. */
export const boardUrl = (space: string | undefined, older: boolean) => {
  const query = new URLSearchParams({ ...(space && { space: ownId(space) }), ...(older && { older: "1" }) });
  return apiFor(space, `requests?${query}`);
};

export const requestUrl = (id: string) => apiFor(id, `requests/${encodeURIComponent(ownId(id))}`);
/** Where tasks of `space`'s Meatspace are added and put aside. */
export const requestsUrl = (space: string, action = "") => apiFor(space, `requests${action}`);

/** A card's space, with the name of the link it's over, if the card is shown among other Meatspaces'. */
export type ShownSpace = TrackerCard["space"] & { on?: string };

/** Every task of the spaces a linked Meatspace shows. */
export const linkBoardUrl = (link: string, older: boolean) =>
  atOther(link, older ? "requests/all?older=1" : "requests/all");

/** A board read from the other end of `space`'s link, as this App knows it; any other as it is. */
export function knownBoard(space: string | undefined, board: TrackerBoard): TrackerBoard {
  const link = space === undefined ? undefined : linkedParts(space)?.link;
  return link ? linkedBoard(link, board) : board;
}

/** A board of `link`'s other end as this App knows it; `on`: said with each space, where own ones are listed too. */
export function linkedBoard(link: string, board: TrackerBoard, on?: string): TrackerBoard {
  const here = (id: string) => linkedId(link, id);
  const spaceOf = (s: TrackerCard["space"]): ShownSpace => ({ ...s, id: here(s.id), ...(on && { on }) });
  const known = ({ key, id, space, opens, by, schedule, subtasks, ...card }: TrackerCard): TrackerCard => ({
    ...card,
    // The same id can be another card of another Meatspace.
    key: here(key),
    ...(id && { id: here(id) }),
    space: spaceOf(space),
    ...(opens && { opens: here(opens) }),
    // Which Meatspace is said once, on the card's own space.
    ...(by && { by: by.map((s) => ({ ...s, id: here(s.id) })) }),
    ...(schedule && { schedule: here(schedule) }),
    ...(subtasks && { subtasks: subtasks.map(known) }),
  });
  const { blocked, running, queued, sleeping, done, older, cut } = board;
  return {
    ...(cut && { cut }),
    blocked: blocked.map(known),
    running: running.map(known),
    queued: queued.map(known),
    sleeping: sleeping.map(known),
    done: done.map(known),
    older,
  };
}
