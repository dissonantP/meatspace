import { LINK_LIMITS, type TrackerBoard, type TrackerCard } from "@meatspace/shared";

/**
 * A linked Meatspace's board of all its spaces with no more cards than one link may put on this one's, parts counted:
 * what needs the user first, and of the finished ones the latest.
 */
export function capBoard({ blocked, running, queued, sleeping, done, older }: TrackerBoard): TrackerBoard {
  let room = LINK_LIMITS.cards;
  let cut = false as boolean;
  const taken = (cards: TrackerCard[]): TrackerCard[] =>
    cards.flatMap(({ subtasks, ...card }) => {
      if (room <= 0) {
        cut = true;
        return [];
      }
      room--;
      const parts = subtasks && taken(subtasks);
      return [{ ...card, ...(parts?.length && { subtasks: parts }) }];
    });
  const board = {
    blocked: taken(blocked),
    running: taken(running),
    queued: taken(queued),
    sleeping: taken(sleeping),
    done: taken([...done].reverse()).reverse(),
    older,
  };
  return cut ? { ...board, cut } : board;
}
