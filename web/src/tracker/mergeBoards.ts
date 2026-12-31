import type { TrackerBoard, TrackerCard } from "@meatspace/shared";
import { COLUMNS, type ColumnList } from "./columns";

/** What a column is ordered by, earliest first, as a board comes from its server. */
const TIMES: Record<ColumnList, (card: TrackerCard) => string | undefined> = {
  blocked: (c) => c.since,
  running: (c) => c.since,
  queued: (c) => c.starts?.at ?? c.since,
  sleeping: (c) => c.since,
  done: (c) => c.doneAt,
};

/** One board of this Meatspace's cards and linked ones', each column in the order it would have on one. */
export function mergeBoards(own: TrackerBoard, others: TrackerBoard[]): TrackerBoard {
  if (!others.length) return own;
  const boards = [own, ...others];
  const merged = { ...own, older: boards.some((b) => b.older) };
  for (const { list } of COLUMNS) {
    const time = TIMES[list];
    merged[list] = boards.flatMap((b) => b[list]).sort((a, b) => (time(a) ?? "").localeCompare(time(b) ?? ""));
  }
  return merged;
}
