import { type CSSProperties, useState } from "react";
import type { Spaces } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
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

/** Beside the Tasks tab, on the others: drops the board down over them, or takes it up. */
export function BoardButton({
  dropped,
  controls,
  onToggle,
}: {
  dropped: boolean;
  controls: string;
  onToggle: () => void;
}) {
  return (
    <IconButton
      name="down"
      label="Task board"
      className="ghost ms-board-button"
      aria-expanded={dropped}
      aria-controls={dropped ? controls : undefined}
      onClick={onToggle}
    />
  );
}

/** A space's board dropped down over its tab: small cards, short, and its lower edge drags. */
export function BoardDrop({
  id,
  spaces,
  space,
  overChat,
  ...linked
}: {
  id: string;
  spaces: Spaces;
  space: string;
  /** The tab under it is the space's chat. */
  overChat: boolean;
} & Pick<Parameters<typeof Board>[0], "there" | "onOwnChat" | "unreachable">) {
  const [saved, save] = useSavedHeight();
  const { panel, size, grab } = useDragSize<HTMLElement>(saved, save, "bottom");
  return (
    <section
      ref={panel}
      id={id}
      className="ms-board-drop"
      aria-label="Task board"
      data-sized={size !== undefined || undefined}
      style={size === undefined ? undefined : ({ "--board-h": `${size}px` } as CSSProperties)}
    >
      <Board key={space} spaces={spaces} space={space} compact chatShown={overChat} {...linked} />
      <hr className="ms-grab ms-board-grab" aria-label="Resize the task board" {...grab} />
    </section>
  );
}
