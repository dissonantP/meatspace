/** A pin's place along the strip, in the strip's scrolled content. */
export type Box = { left: number; width: number };

/** Which place the pin from `from` lands in with the pointer at `x`: after every other pin whose middle it has passed. */
export function dropIndex(x: number, boxes: Box[], from: number) {
  return boxes.filter((b, i) => i !== from && b.left + b.width / 2 < x).length;
}

/** How far each pin moves over while the one from `from` would land at `to`: the others make room, and it takes the gap. */
export function shifts(boxes: Box[], from: number, to: number) {
  const moved = boxes[from];
  const target = boxes[to];
  if (!moved || !target) return boxes.map(() => 0);
  return boxes.map((_, i) => {
    if (i === from) return target.left + (to > from ? target.width - moved.width : 0) - moved.left;
    if (i > from && i <= to) return -moved.width;
    return i >= to && i < from ? moved.width : 0;
  });
}

/** How far a finger's pin follows it, `dx` from where it was picked up, without leaving the pins. */
export function follow(boxes: Box[], from: number, dx: number) {
  const [first, moved, last] = [boxes[0], boxes[from], boxes.at(-1)];
  if (!first || !moved || !last) return 0;
  return Math.max(first.left - moved.left, Math.min(dx, last.left + last.width - moved.left - moved.width));
}

/** The width at each end of the strip where a drag scrolls it, and the most it scrolls in a frame. */
export const EDGE = 40;
const STEP = 10;

/** How far to scroll the strip between `left` and `right` in a frame with a drag at `x`, faster nearer the end. */
export function edgeScroll(x: number, left: number, right: number) {
  const zone = Math.min(EDGE, (right - left) / 4);
  const into = x < left + zone ? x - left - zone : x > right - zone ? x - right + zone : 0;
  return Math.round(Math.max(-1, Math.min(1, into / zone)) * STEP);
}
