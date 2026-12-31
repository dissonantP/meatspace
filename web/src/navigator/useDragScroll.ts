import { type RefObject, useEffect, useRef } from "react";
import { EDGE, edgeScroll } from "../shell/pinReorder";
import { dropIdAt } from "../ui/touchDrag";

type Point = { x: number; y: number };

/**
 * Blank space the height of a scroll zone at both ends of `list` while a finger drags, so its end rows can be brought
 * out of the zones and dropped on. The rows stay where they are on screen.
 */
export function roomAtEnds(list: HTMLElement | null, on: boolean) {
  if (!list || on === list.style.getPropertyValue("--drag-room") > "") return;
  if (on && list.scrollHeight <= list.clientHeight) return;
  // Read first: taking the room away clamps the position by itself.
  const at = list.scrollTop;
  if (on) list.style.setProperty("--drag-room", `${EDGE}px`);
  else list.style.removeProperty("--drag-room");
  list.scrollTop = at + (on ? EDGE : -EDGE);
}

/** Whether a finger at `y` is where it scrolls `list`, if there's anything to scroll. */
export function inScrollZone(list: HTMLElement | null, y: number) {
  if (!list || list.scrollHeight <= list.clientHeight) return false;
  const { top, bottom } = list.getBoundingClientRect();
  return edgeScroll(y, top, bottom) !== 0;
}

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
