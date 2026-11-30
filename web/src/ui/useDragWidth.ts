import { type PointerEvent, useRef, useState } from "react";
import "./grab.css";

/**
 * A panel resized by dragging one of its edges: `edge` is the side the grab sits on. Give the panel
 * `panel` and its width as `width` (px, or undefined for its default), and spread `grab` on an
 * `<hr className="ms-grab">` along that edge. `save` gets what the panel actually came to once the
 * drag ends.
 */
export function useDragWidth<T extends HTMLElement>(
  saved: number | undefined,
  save: (width: number) => void,
  edge: "left" | "right",
) {
  const panel = useRef<T>(null);
  // The width while dragging.
  const [dragged, setDragged] = useState<number>();

  const drag = (e: PointerEvent<HTMLHRElement>) => {
    const box = panel.current?.getBoundingClientRect();
    if (box) setDragged(edge === "right" ? e.clientX - box.left : box.right - e.clientX);
  };
  const start = (e: PointerEvent<HTMLHRElement>) => {
    // Otherwise the browser may start dragging the selection instead, and cancel the resize.
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag(e);
  };
  const end = () => {
    if (dragged === undefined || !panel.current) return;
    save(panel.current.getBoundingClientRect().width);
    setDragged(undefined);
  };

  return {
    panel,
    width: dragged ?? saved,
    grab: {
      "aria-orientation": "vertical" as const,
      "data-dragging": dragged !== undefined || undefined,
      onPointerDown: start,
      onPointerMove: (e: PointerEvent<HTMLHRElement>) => dragged !== undefined && drag(e),
      onPointerUp: end,
      onPointerCancel: end,
    },
  };
}
