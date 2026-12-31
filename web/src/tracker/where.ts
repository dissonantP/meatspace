import type { TrackerBoard, TrackerCard } from "@meatspace/shared";
import { apiFor, linkedId, linkedParts, ownId } from "../linked/address";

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

/** A board read from the other end of `space`'s link, as this App knows it; any other as it is. */
export function knownBoard(space: string | undefined, board: TrackerBoard): TrackerBoard {
  const link = space === undefined ? undefined : linkedParts(space)?.link;
  if (!link) return board;
  const here = (id: string) => linkedId(link, id);
  const spaceOf = (s: TrackerCard["space"]) => ({ ...s, id: here(s.id) });
  const known = ({ id, space, opens, by, schedule, subtasks, ...card }: TrackerCard): TrackerCard => ({
    ...card,
    ...(id && { id: here(id) }),
    space: spaceOf(space),
    ...(opens && { opens: here(opens) }),
    ...(by && { by: by.map(spaceOf) }),
    ...(schedule && { schedule: here(schedule) }),
    ...(subtasks && { subtasks: subtasks.map(known) }),
  });
  const { blocked, running, queued, sleeping, done, older } = board;
  return {
    blocked: blocked.map(known),
    running: running.map(known),
    queued: queued.map(known),
    sleeping: sleeping.map(known),
    done: done.map(known),
    older,
  };
}
