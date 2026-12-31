import { type RefObject, useEffect, useRef } from "react";

type Point = { x: number; y: number };

/** Handlers of a touch drag; `id` is the `data-drop-id` of the element under the finger, at `at`. */
export type TouchDrag = {
  onPick: (at: Point) => void;
  onOver: (id: string | undefined, at: Point) => void;
  onDrop: (id: string | undefined, at: Point) => void;
  onCancel: () => void;
};

/** How long a finger rests before the element is picked up; shorter than the ~500 ms that opens the context menu. */
const HOLD_MS = 300;
/** Finger travel before it counts as a scroll (while waiting) or as a drag (once held). */
const SLOP = 10;
const MOVE = 4;

export const dropIdAt = (x: number, y: number) =>
  document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop-id]")?.dataset.dropId;

/**
 * Follows a finger on `node` (see useTouchDrag), `touching` being true while one is down. Returns what stops it.
 */
export function trackTouch(node: HTMLElement, touch: () => TouchDrag, touching: { current: boolean }) {
  let phase: "idle" | "waiting" | "held" | "dragging" = "idle";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let x = 0;
  let y = 0;
  const reset = () => {
    clearTimeout(timer);
    phase = "idle";
    touching.current = false;
  };
  /** Puts down what was picked up, if anything was. */
  const abandon = () => {
    if (phase === "dragging" || phase === "held") touch().onCancel();
    reset();
  };
  const start = (e: TouchEvent) => {
    abandon();
    const t = e.touches[0];
    if (e.touches.length !== 1 || !t) return;
    touching.current = true;
    phase = "waiting";
    x = t.clientX;
    y = t.clientY;
    timer = setTimeout(() => {
      // Picked up: the lifted look and a buzz; the long-press menu is suppressed from here on.
      phase = "held";
      navigator.vibrate?.(10);
      touch().onPick({ x, y });
    }, HOLD_MS);
  };
  const move = (e: TouchEvent) => {
    const t = e.touches[0];
    if (phase === "idle" || !t) return;
    const far = Math.hypot(t.clientX - x, t.clientY - y);
    if (phase === "waiting") {
      // Moving before the hold is a scroll.
      if (far > SLOP) reset();
      return;
    }
    if (e.cancelable) e.preventDefault();
    if (phase === "held" && far > MOVE) {
      phase = "dragging";
    }
    if (phase === "dragging") touch().onOver(dropIdAt(t.clientX, t.clientY), { x: t.clientX, y: t.clientY });
  };
  const end = (e: TouchEvent) => {
    if (phase === "held") {
      // Released without moving: put the row down and open the ⋯ menu here instead (no click either).
      if (e.cancelable) e.preventDefault();
      const t = e.changedTouches[0];
      touch().onCancel();
      reset();
      if (t)
        node.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: t.clientX, clientY: t.clientY }),
        );
      return;
    }
    if (phase === "dragging") {
      // No click after a drag.
      if (e.cancelable) e.preventDefault();
      const t = e.changedTouches[0];
      touch().onDrop(t && dropIdAt(t.clientX, t.clientY), { x: t?.clientX ?? x, y: t?.clientY ?? y });
    }
    reset();
  };
  // The long press that would open the menu must not fire once the row is picked up. This listener sits on the
  // text inside the row, so stopping propagation here keeps React's delegated onContextMenu (at the root) from seeing it.
  const menu = (e: Event) => {
    if (phase === "held" || phase === "dragging") {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  node.addEventListener("touchstart", start, { passive: true });
  node.addEventListener("touchmove", move, { passive: false });
  node.addEventListener("touchend", end);
  node.addEventListener("touchcancel", abandon);
  node.addEventListener("contextmenu", menu);
  return () => {
    node.removeEventListener("touchstart", start);
    node.removeEventListener("touchmove", move);
    node.removeEventListener("touchend", end);
    node.removeEventListener("touchcancel", abandon);
    node.removeEventListener("contextmenu", menu);
    abandon();
  };
}

/**
 * Drag by touch. HTML5 drag and drop doesn't start from a touch on Chrome Android, so this follows the finger itself.
 * A finger that moves before the hold is a scroll and is left alone. After the hold, touchmove is cancelled so the
 * page stops scrolling and the finger drags; a hold that never moves opens the ⋯ menu on release.
 * Returns a ref that is true while a finger is down, for ignoring the browser's own drag then.
 */
export function useTouchDrag(el: RefObject<HTMLElement | null>, touch: TouchDrag | undefined) {
  const latest = useRef(touch);
  latest.current = touch;
  const touching = useRef(false);
  const on = !!touch;
  useEffect(() => {
    const node = el.current;
    if (!on || !node) return;
    return trackTouch(node, () => latest.current as TouchDrag, touching);
  }, [el, on]);
  return touching;
}
