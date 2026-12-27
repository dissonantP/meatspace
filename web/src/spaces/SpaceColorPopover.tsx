import type { SpaceColor } from "@meatspace/shared";
import { type ToggleEvent, useEffect, useRef, useState } from "react";
import { errorText } from "../api";
import { useAnchored } from "../ui/anchor";
import { SpaceColorField } from "../ui/SpaceColorField";
import { ErrorState } from "../ui/StatePatterns";
import { updateSpace } from "./spaceSettings";
import type { Space } from "./spaces";
import "./space-color-popover.css";

/**
 * Picks a space's color in a popover beside the control that opened it (a bottom sheet on a phone); each pick is
 * saved at once. It's the picker with the default colors below, and closes on Esc or a click outside.
 */
export function SpaceColorPopover({
  space,
  anchor,
  onSaved,
  onClose,
}: {
  space: Space;
  /** What it opens beside: the row's ⋯, or the title's. */
  anchor: HTMLElement | null;
  onSaved: () => void;
  onClose: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const from = useRef(anchor);
  const [open, setOpen] = useState(false);
  const [color, setColor] = useState(space.color);
  const [error, setError] = useState<string>();
  useAnchored(open, card, from);
  useEffect(() => card.current?.showPopover(), []);
  const pick = async (next: SpaceColor | undefined) => {
    const was = color;
    setColor(next);
    setError(undefined);
    try {
      await updateSpace(space.id, { settings: { color: next ?? null } });
      onSaved();
    } catch (e) {
      setColor(was);
      setError(errorText(e));
    }
  };
  return (
    <div
      ref={card}
      popover="auto"
      role="dialog"
      // Its colour is saved as it's picked.
      data-kept
      aria-label={`Color of ${space.name}`}
      className="ms-popover ms-color-popover"
      onToggle={(e: ToggleEvent<HTMLDivElement>) => {
        setOpen(e.newState === "open");
        if (e.newState === "closed") onClose();
      }}
    >
      <div className="ms-options-title">Color of {space.name}</div>
      <SpaceColorField value={color} onChange={(c) => void pick(c)} />
      {error && <ErrorState message={error} />}
    </div>
  );
}
