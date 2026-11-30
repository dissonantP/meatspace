import type { WheelEvent } from "react";

/** Lets a mouse wheel scroll a strip that scrolls sideways with its scrollbar hidden (Ctrl+wheel is zoom). */
export function wheelSideways(e: WheelEvent<HTMLElement>) {
  if (!e.ctrlKey && !e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
}
