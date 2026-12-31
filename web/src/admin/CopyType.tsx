import { type ReactNode, useEffect, useRef } from "react";
import { TickAll } from "../ui/TickAll";
import "./copy.css";

type Props = {
  label: string;
  /** How many of those the box covers are ticked, and how many it covers. */
  ticked: number;
  of: number;
  /** By the label, e.g. "2 of 3". */
  count: ReactNode;
  disabled?: boolean | undefined;
  onTick: (on: boolean) => void;
  /** Opened once, e.g. for the item a link names; else closed to begin with. */
  open?: boolean;
  /** Ticking its box opens it, so nothing is taken or given unseen. */
  reveal?: boolean;
  children: ReactNode;
};

/** A type of what's copied: the box that ticks all of it, beside what opens to its items. */
export function CopyType({ label, ticked, of, count, disabled, onTick, open, reveal, children }: Props) {
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (open && details.current) details.current.open = true;
  }, [open]);
  const tick = (on: boolean) => {
    if (on && reveal && details.current) details.current.open = true;
    onTick(on);
  };
  return (
    <div className="ms-copy-type">
      <TickAll label={`All ${label.toLowerCase()}`} ticked={ticked} of={of} disabled={disabled} onChange={tick} />
      <details ref={details}>
        <summary>
          {label} <span className="ms-row-detail">{count}</span>
        </summary>
        {children}
      </details>
    </div>
  );
}
