import { type RefObject, useEffect, useRef } from "react";
import { edgeScroll } from "../shell/pinReorder";
import { dropIdAt } from "../ui/touchDrag";

type Point = { x: number; y: number };

/**
 * Scrolls `list` while a finger drags near its top or bottom, which the browser only does for a mouse. Returns where
 * to say the finger is (undefined once it's lifted); `over` hears what's under a finger held still as the list moves.
 */
export function useDragScroll(list: RefObject<HTMLElement | null>, over: (id: string | undefined, at: Point) => void) {
  const finger = useRef<Point>(undefined);
  const latest = useRef(over);
  latest.current = over;
  const frame = useRef(0);
  const step = () => {
    const node = list.current;
    const at = finger.current;
    if (!node || !at) return;
    const { top, bottom } = node.getBoundingClientRect();
    const before = node.scrollTop;
    node.scrollTop += edgeScroll(at.y, top, bottom);
    if (node.scrollTop !== before) latest.current(dropIdAt(at.x, at.y), at);
    frame.current = requestAnimationFrame(step);
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return (at: Point | undefined) => {
    finger.current = at;
    cancelAnimationFrame(frame.current);
    if (at) frame.current = requestAnimationFrame(step);
  };
}
