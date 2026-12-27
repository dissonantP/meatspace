import { useState } from "react";
import type { Spaces } from "../spaces/spaces";
import { usePhone } from "../ui/phone";
import { useDragSize } from "../ui/useDragSize";
import { Board } from "./Tracker";
import "./board-drop.css";

const HEIGHT_KEY = "meatspace.boardHeight";

/** The height the user dragged the board to, in px, kept per browser; undefined for as tall as its cards. */
function useSavedHeight() {
  const [height, setHeight] = useState(() => {
    try {
      return Number(localStorage.getItem(HEIGHT_KEY)) || undefined;
    } catch {
      return undefined;
    }
  });
  const save = (px: number) => {
    setHeight(px);
    try {
      localStorage.setItem(HEIGHT_KEY, String(px));
    } catch {
      // Storage unavailable: it just isn't remembered.
    }
  };
  return [height, save] as const;
}

/** A space's board dropped down over its tab: dense, short, a line a card on a phone, and its lower edge drags. */
export function BoardDrop({
  id,
  spaces,
  space,
  onHere,
}: {
  id: string;
  spaces: Spaces;
  space: string;
  onHere: () => void;
}) {
  const phone = usePhone();
  const [saved, save] = useSavedHeight();
  const { panel, size, grab } = useDragSize<HTMLElement>(saved, save, "bottom");
  return (
    <section
      ref={panel}
      id={id}
      className="ms-board-drop"
      aria-label="Task board"
      data-sized={size !== undefined || undefined}
      style={size === undefined ? undefined : { height: size }}
    >
      <Board key={space} spaces={spaces} space={space} onHere={onHere} lines={phone} dense />
      <hr className="ms-grab ms-board-grab" aria-label="Resize the task board" {...grab} />
    </section>
  );
}
