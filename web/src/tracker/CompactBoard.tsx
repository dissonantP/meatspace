import type { TrackerCard, TrackerBoard as TrackerShape } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { IconButton } from "../ui/Icon";
import { usePhone } from "../ui/phone";
import { nameOf } from "./cardText";
import { COLUMNS } from "./columns";
import { StatusMark } from "./StatusMark";

/**
 * The board dropped down over a tab: every column on screen at once, an empty one a sliver, and each card only its
 * mark and title. Tapping one shows the whole card, with all it says and does, over the columns. On a phone, what's
 * asleep or finished is a sliver too, so the rest is readable, until it's tapped.
 */
export function CompactBoard({
  board,
  card: cardOf,
  onAdd,
  onOlder,
  older,
}: {
  board: TrackerShape;
  card: (card: TrackerCard) => ReactNode;
  onAdd?: (() => void) | undefined;
  onOlder?: (() => void) | undefined;
  /** Whether finished cards older than a day are shown. */
  older: boolean;
}) {
  const [key, setKey] = useState<string>();
  const phone = usePhone();
  const [unfolded, setUnfolded] = useState<string>();
  const list = COLUMNS.find(({ list }) => board[list].some((card) => card.key === key))?.list;
  const open = list && board[list].find((card) => card.key === key);
  return (
    <>
      {open && (
        <div className="ms-compact-open" data-list={list}>
          <ul>{cardOf(open)}</ul>
          <IconButton name="x" label="Close" className="ghost" onClick={() => setKey(undefined)} />
        </div>
      )}
      <div className="ms-compact">
        {COLUMNS.map(({ list, label, short }) => {
          const count = board[list].length;
          const folds = phone && count > 0 && (list === "sleeping" || list === "done");
          const folded = folds && unfolded !== list;
          const name = (
            <>
              <span>{short}</span>
              <b>{count}</b>
            </>
          );
          return (
            <section
              key={list}
              className="ms-compact-col"
              data-list={list}
              data-thin={!count || folded || undefined}
              data-folded={folded || undefined}
              aria-label={list === "done" && older ? "Done" : label}
            >
              <h2 className="ms-compact-head">
                {folds ? (
                  <button
                    type="button"
                    className="ghost ms-compact-fold"
                    aria-expanded={!folded}
                    onClick={() => setUnfolded(folded ? list : undefined)}
                  >
                    {name}
                  </button>
                ) : (
                  name
                )}
                {list === "open" && onAdd && (
                  <IconButton name="plus" label="Add task" className="ghost" onClick={onAdd} />
                )}
              </h2>
              <ul hidden={folded}>
                {board[list].map((card) => (
                  <li key={card.key}>
                    <button
                      type="button"
                      className="ghost ms-small"
                      aria-expanded={card.key === key}
                      title={nameOf(card)}
                      onClick={() => setKey(card.key === key ? undefined : card.key)}
                    >
                      <StatusMark status={card.status} end={card.end} />
                      {nameOf(card)}
                    </button>
                  </li>
                ))}
                {list === "done" && onOlder && (
                  <li>
                    <button type="button" className="ghost ms-small" onClick={onOlder}>
                      Show older
                    </button>
                  </li>
                )}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
