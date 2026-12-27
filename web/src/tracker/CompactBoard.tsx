import type { TrackerCard, TrackerBoard as TrackerShape } from "@meatspace/shared";
import { type ReactNode, useRef, useState } from "react";
import { IconButton } from "../ui/Icon";
import { usePhone } from "../ui/phone";
import { useAtLeast } from "../ui/useAtLeast";
import { COLUMNS } from "./columns";

/**
 * The board dropped down over a tab: every column on screen at once and each card as small as `card` makes it here.
 * Where there's width for it the columns are even. Where there isn't, an empty one is a sliver, and on a phone what's
 * asleep or finished is one too, so the rest is readable, until it's tapped.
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
  const phone = usePhone();
  const [unfolded, setUnfolded] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const even = useAtLeast(box, probe);
  return (
    <div ref={box} className="ms-compact" data-even={even || undefined}>
      <span ref={probe} className="ms-compact-probe" aria-hidden />
      {COLUMNS.map(({ list, label, short }) => {
        const count = board[list].length;
        const folds = phone && !even && count > 0 && (list === "sleeping" || list === "done");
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
            data-thin={folded || (!even && !count) || undefined}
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
              {list === "queued" && onAdd && (
                <IconButton name="plus" label="Add task" className="ghost" onClick={onAdd} />
              )}
            </h2>
            <ul hidden={folded}>
              {board[list].map(cardOf)}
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
  );
}
