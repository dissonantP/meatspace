import type { TrackerCard, TrackerBoard as TrackerShape } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { Glyph, IconButton } from "../ui/Icon";
import { lineOf, nameOf } from "./cardText";
import { StatusMark } from "./StatusMark";

/** The order of the lines: what waits for the user, then what's open. */
const LISTS = ["blocked", "open", "queued", "sleeping", "done"] as const;

/** One function for good, so React calls it when a card opens and not on every poll. */
const reveal = (line: HTMLLIElement | null) => line?.scrollIntoView({ block: "nearest" });

/**
 * The board on a phone: every card as one line, its mark and title, in one list that scrolls. Tapping a line opens
 * the card under it, with all it says and does.
 */
export function BoardLines({
  board,
  card: cardOf,
  onAdd,
  onOlder,
}: {
  board: TrackerShape;
  card: (card: TrackerCard) => ReactNode;
  onAdd?: (() => void) | undefined;
  onOlder?: (() => void) | undefined;
}) {
  const [open, setOpen] = useState<string>();
  return (
    <ul className="ms-board-lines">
      {LISTS.map((list) => (
        <Lines key={list} list={list} cards={board[list]} open={open} onOpen={setOpen} card={cardOf}>
          {list === "open" && onAdd && (
            <li className="ms-board-line">
              <button type="button" className="ghost ms-board-line-head" onClick={onAdd}>
                <span className="ms-mark">
                  <Glyph name="plus" />
                </span>
                Add task
              </button>
            </li>
          )}
          {list === "done" && onOlder && (
            <li className="ms-board-line">
              <button type="button" className="ghost ms-board-line-head" onClick={onOlder}>
                <span className="ms-mark" />
                Show older
              </button>
            </li>
          )}
        </Lines>
      ))}
    </ul>
  );
}

function Lines({
  list,
  cards,
  open,
  onOpen,
  card: cardOf,
  children,
}: {
  list: (typeof LISTS)[number];
  cards: TrackerCard[];
  open: string | undefined;
  onOpen: (key: string | undefined) => void;
  card: (card: TrackerCard) => ReactNode;
  /** What goes after its lines. */
  children: ReactNode;
}) {
  return (
    <>
      {cards.map((card) => (
        <li
          key={card.key}
          className="ms-board-line"
          data-list={list}
          // Opened, its card comes into view.
          ref={open === card.key ? reveal : undefined}
        >
          {open === card.key ? (
            <>
              <ul>{cardOf(card)}</ul>
              <IconButton name="x" label="Close" className="ghost" onClick={() => onOpen(undefined)} />
            </>
          ) : (
            <button type="button" className="ghost ms-board-line-head" onClick={() => onOpen(card.key)}>
              <StatusMark status={card.status} end={card.end} />
              <span className="ms-board-line-title">
                {nameOf(card)}
                {list === "blocked" && card.title && <span className="ms-board-line-ask"> · {lineOf(card)}</span>}
              </span>
            </button>
          )}
        </li>
      ))}
      {children}
    </>
  );
}
