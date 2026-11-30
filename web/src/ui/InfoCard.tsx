import { type ReactNode, type ToggleEvent, useId, useRef, useState } from "react";
import { useAnchored } from "./anchor";
import { IconButton } from "./Icon";
import "./info-card.css";

/**
 * An info icon to put next to a label, that opens a card explaining the label's concept on click.
 * A click outside or Esc closes it. The card sits in the top layer, so no scrolling parent clips it,
 * and follows its icon while the page scrolls.
 */
export function InfoCard({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useAnchored(open, card, button);

  return (
    <>
      <IconButton ref={button} name="info" label={`About ${label}`} className="ghost ms-info" popoverTarget={id} />
      <div
        ref={card}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        className="ms-popover ms-info-card"
        onToggle={(e: ToggleEvent<HTMLDivElement>) => setOpen(e.newState === "open")}
      >
        {children}
      </div>
    </>
  );
}
