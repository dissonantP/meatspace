import { type PointerEvent, useRef, useState } from "react";
import "./grab.css";

/** The width a panel comes to when the pointer is at `clientX`, having grabbed `grabbed` px from the edge. */
export function edgeWidth(
  edge: "left" | "right",
  box: { left: number; right: number },
  clientX: number,
  grabbed: number,
) {
  const x = clientX - grabbed;
  return edge === "right" ? x - box.left : box.right - x;
}

/** How far from the edge a pointer at `clientX` sits. */
export function grabOffset(edge: "left" | "right", box: { left: number; right: number }, clientX: number) {
  return clientX - (edge === "right" ? box.right : box.left);
}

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

  // How far the pointer sat from the edge when it grabbed (the zone straddles the border), so the edge stays under it.
  const grabbed = useRef(0);

  const drag = (e: PointerEvent<HTMLHRElement>) => {
    const box = panel.current?.getBoundingClientRect();
    if (!box) return;
    setDragged(edgeWidth(edge, box, e.clientX, grabbed.current));
  };
  const start = (e: PointerEvent<HTMLHRElement>) => {
    const box = panel.current?.getBoundingClientRect();
    grabbed.current = box ? grabOffset(edge, box, e.clientX) : 0;
    // Otherwise the browser may start dragging the selection instead, and cancel the resize.
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    // Starts the drag: moves only count once there's a width being dragged.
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
