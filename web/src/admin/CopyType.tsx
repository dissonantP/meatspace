import { type ReactNode, useEffect, useRef } from "react";
import { TickAll } from "../ui/TickAll";
import "./copy.css";

type Props = {
  label: string;
  /** The ids the box covers, and those of them that are ticked. */
  all: readonly string[];
  picked: readonly string[];
  /** By the label, e.g. "2 of 3". */
  count: ReactNode;
  disabled?: boolean | undefined;
  onPick: (picked: string[]) => void;
  /** Opened once, e.g. for the item a link names; else closed to begin with. */
  open?: boolean;
  /** Ticking its box opens it, so nothing is taken or given unseen. */
  reveal?: boolean;
  children: ReactNode;
};

/** A type of what's copied: the box that ticks all of it, beside what opens to its items. */
export function CopyType({ label, all, picked, count, disabled, onPick, open, reveal, children }: Props) {
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (open && details.current) details.current.open = true;
  }, [open]);
  const pick = (next: string[]) => {
    if (next.length && reveal && details.current) details.current.open = true;
    onPick(next);
  };
  return (
    <div className="ms-copy-type">
      <TickAll label={`All ${label.toLowerCase()}`} all={all} picked={picked} disabled={disabled} onChange={pick} />
      <details ref={details}>
        <summary>
          {label} <span className="ms-row-detail">{count}</span>
        </summary>
        {children}
      </details>
    </div>
  );
}
