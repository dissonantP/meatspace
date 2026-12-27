import { type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import "./grab.css";

/** The side of a panel its grab sits on. */
type Edge = "left" | "right" | "bottom";
type Box = { left: number; right: number; top: number; bottom: number };
type Point = { clientX: number; clientY: number };

/** How far a pointer travels, in px, before it's a drag rather than a shaky tap. */
const SLOP = 4;

/** How far from the edge a pointer at `at` sits. */
export function grabOffset(edge: Edge, box: Box, at: Point) {
  return (edge === "bottom" ? at.clientY : at.clientX) - box[edge];
}

/** The width (from a side edge) or height (from the bottom one) a panel comes to, the pointer at `at`. */
export function edgeSize(edge: Edge, box: Box, at: Point, grabbed: number) {
  const to = grabOffset(edge, box, at) - grabbed;
  return edge === "left" ? box.right - box.left - to : box[edge] - box[edge === "right" ? "left" : "top"] + to;
}

/**
 * What to keep after dragging a panel whose size is only the most it takes: it went from `from` to `came`, the pointer
 * asking for `asked`. Undefined where it didn't move, having no more to show; past the end of what it has, what was
 * asked for, so it has that room once there's more.
 */
export function mostSize(from: number, came: number, asked: number) {
  return Math.abs(came - from) < 1 ? undefined : Math.max(came, asked);
}

/**
 * A panel resized by dragging one of its edges: `edge` is the side the grab sits on. Give the panel
 * `panel` and its width or height as `size` (px, or undefined for its default), and spread `grab` on an
 * `<hr className="ms-grab">` along that edge. `save` gets what the panel actually came to once a
 * drag that moved ends. With `close`, a drag to under half the panel's least width closes it instead,
 * and `closing` says that letting go now would. With `upTo`, the size is the most the panel takes (`mostSize`).
 */
export function useDragSize<T extends HTMLElement>(
  saved: number | undefined,
  save: (size: number) => void,
  edge: Edge,
  { close, upTo }: { close?: () => void; upTo?: boolean } = {},
) {
  const panel = useRef<T>(null);
  // The size while dragging.
  const [dragged, setDragged] = useState<number>();
  const moved = useRef(false);
  const [closing, setClosing] = useState(false);
  const from = useRef<Point>({ clientX: 0, clientY: 0 });

  // How far the pointer sat from the edge when it grabbed (the zone straddles the border), so the edge stays under it.
  const grabbed = useRef(0);
  // What the panel came to when it was grabbed.
  const began = useRef(0);

  // Read once the dragged size is laid out: no narrower than the panel's least, so only a drag past
  // that falls under half of it.
  useLayoutEffect(() => {
    const box = panel.current?.getBoundingClientRect();
    if (!close || dragged === undefined || !box) return;
    setClosing(dragged < (edge === "bottom" ? box.height : box.width) / 2);
  }, [close, dragged, edge]);

  const sizeOf = (box: DOMRect) => (edge === "bottom" ? box.height : box.width);
  const drag = (e: PointerEvent<HTMLHRElement>) => {
    const box = panel.current?.getBoundingClientRect();
    if (!box) return;
    setDragged(edgeSize(edge, box, e, grabbed.current));
  };
  const start = (e: PointerEvent<HTMLHRElement>) => {
    const box = panel.current?.getBoundingClientRect();
    began.current = box ? sizeOf(box) : 0;
    grabbed.current = box ? grabOffset(edge, box, e) : 0;
    moved.current = false;
    from.current = { clientX: e.clientX, clientY: e.clientY };
    // Otherwise the browser may start dragging the selection instead, and cancel the resize.
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    // Starts the drag: moves only count once there's a size being dragged.
    drag(e);
  };
  const end = () => {
    if (dragged === undefined || !panel.current) return;
    const box = panel.current.getBoundingClientRect();
    // A tap leaves it as it was, which may be at its default.
    // A closed panel keeps the size it had, to open at.
    if (moved.current && closing) close?.();
    else if (moved.current) {
      const came = sizeOf(box);
      const kept = upTo ? mostSize(began.current, came, dragged) : came;
      if (kept !== undefined) save(kept);
    }
    setDragged(undefined);
    setClosing(false);
  };

  return {
    panel,
    size: dragged ?? saved,
    closing,
    grab: {
      "aria-orientation": edge === "bottom" ? ("horizontal" as const) : ("vertical" as const),
      "data-dragging": dragged !== undefined || undefined,
      onPointerDown: start,
      onPointerMove: (e: PointerEvent<HTMLHRElement>) => {
        if (dragged === undefined) return;
        const by = Math.hypot(e.clientX - from.current.clientX, e.clientY - from.current.clientY);
        moved.current ||= by >= SLOP;
        drag(e);
      },
      onPointerUp: end,
      onPointerCancel: end,
    },
  };
}
