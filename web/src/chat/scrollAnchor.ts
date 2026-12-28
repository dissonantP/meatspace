/**
 * Keeping what a reader is looking at where it is, whatever changes around it. Not the browser's own
 * scroll anchoring, which Safari (so every iOS browser) lacks.
 */

export type Anchor = {
  scrollTop: number;
  /** What was in view, the best to hold on to first, each with where it was in the scrolled content. */
  marks: { el: Element; y: number }[];
};

/** What moves to stay at the end of the log, so holding on to it would move everything else. */
const MOVES = ".ms-chat-working, .ms-chat-pending";

/**
 * Marks what `box` shows: what starts in view from the top down, then what starts above it, each innermost
 * first: a box stays put while more comes in at its top, so it says less than what's in it. Several, since
 * any one can be gone after a change (a step folding away).
 */
export function capture(box: HTMLElement): Anchor {
  const { top, bottom } = box.getBoundingClientRect();
  const within: Anchor["marks"] = [];
  const above: Anchor["marks"] = [];
  const visit = (parent: Element) => {
    for (const el of parent.children) {
      const r = el.getBoundingClientRect();
      if (!r.height || r.bottom <= top || el.matches(MOVES)) continue;
      if (r.top >= bottom || within.length >= MARKS) return;
      // Not into what scrolls by itself (an opened output): its own scrolling isn't the log's.
      if (el.scrollHeight <= el.clientHeight || !SCROLLS.test(getComputedStyle(el).overflowY)) visit(el);
      (r.top >= top ? within : above).push({ el, y: r.top - top + box.scrollTop });
    }
  };
  visit(box);
  return { scrollTop: box.scrollTop, marks: [...within, ...above] };
}
const MARKS = 40;
const SCROLLS = /auto|scroll/;

/** Scrolls `box` by however far the first mark still there has moved in its content since `anchor`. */
export function restore(box: HTMLElement, anchor: Anchor) {
  // Hidden, it has nowhere to be.
  if (!box.clientHeight) return;
  const { top } = box.getBoundingClientRect();
  for (const { el, y } of anchor.marks) {
    if (!el.isConnected) continue;
    const r = el.getBoundingClientRect();
    if (!r.height) continue;
    const moved = r.top - top + box.scrollTop - y;
    if (Math.abs(moved) < 0.5) return;
    // Content that shrank has already pulled the scroll up to its new end: go from where it was. Otherwise
    // go from where it is, which has any scrolling done since.
    const clamped = box.scrollTop < anchor.scrollTop && box.scrollHeight - box.scrollTop - box.clientHeight < 1;
    box.scrollTop = (clamped ? anchor.scrollTop : box.scrollTop) + moved;
    return;
  }
}
