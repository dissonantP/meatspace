import { TrackerBoard, type TrackerCard } from "@meatspace/shared";
import { useEffect, useMemo, useState } from "react";
import { usePolled } from "../usePolled";
import { COLUMNS } from "./columns";
import { boardUrl, knownBoard } from "./where";

const KEY = "meatspace.boards";
/** How many boards are kept: those shown last. */
const KEPT = 12;

const parse = (body: unknown) => TrackerBoard.parse(body);

/** The boards as they were last shown, by space ("" for all spaces'), the last one last. */
function all(): [string, unknown][] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((entry): entry is [string, unknown] => Array.isArray(entry)) : [];
  } catch {
    return [];
  }
}

/** The board this browser last showed for a space, or for all of them, if that can still be read. */
export const lastBoard = (space = ""): TrackerBoard | undefined =>
  TrackerBoard.safeParse(all().find(([of]) => of === space)?.[1]).data;

export function keepBoard(space = "", board: TrackerBoard) {
  try {
    localStorage.setItem(KEY, JSON.stringify([...all().filter(([of]) => of !== space), [space, board]].slice(-KEPT)));
  } catch {
    // Storage unavailable or full: it starts empty next time.
  }
}

/** On logging out: they name the user's tasks. */
export function forgetBoards() {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}

/** The card, or subtask, with this key. */
export function cardIn(board: TrackerBoard, key: string): TrackerCard | undefined {
  const find = (cards: TrackerCard[]): TrackerCard | undefined => {
    for (const card of cards) {
      const found = card.key === key ? card : find(card.subtasks ?? []);
      if (found) return found;
    }
  };
  return find(COLUMNS.flatMap(({ list }) => board[list]));
}

/**
 * A space's board, or all spaces', read again every `everyMs`. Until the server first answers it's the one this browser
 * showed last, with `isLast`. `older`: with every finished task, which isn't kept.
 */
export function useBoard(space: string | undefined, older: boolean, everyMs: number) {
  const { value, error, refresh } = usePolled(boardUrl(space, older), parse, everyMs);
  const [last] = useState(() => lastBoard(space));
  useEffect(() => {
    if (value && !older) keepBoard(space, value);
  }, [value, older, space]);
  // Kept as it was read: a linked space's is known by both ids only here.
  const read = value ?? last;
  const board = useMemo(() => read && knownBoard(space, read), [read, space]);
  const again = async () => {
    const now = await refresh();
    return now && knownBoard(space, now);
  };
  return { board, isLast: !value, error, refresh: again };
}
