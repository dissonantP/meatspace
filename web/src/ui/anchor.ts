import { type RefObject, useCallback, useEffect } from "react";
import "./anchor.css";

/**
 * Places `card` below `anchor`, or above it when it fits only there, or else on the side with more room,
 * as tall as that side allows. It lines up with the anchor's left edge, or its right edge near the
 * window's right, kept `gap` inside the viewport.
 */
function place(card: HTMLElement, a: DOMRect) {
  const gap = Number.parseFloat(getComputedStyle(card).getPropertyValue("--sp-4"));
  card.style.maxHeight = "";
  const { offsetWidth: w, offsetHeight: h } = card;
  // The room on each side: half a gap from the anchor, a gap from the window's edge.
  const below = innerHeight - a.bottom - 1.5 * gap;
  const above = a.top - 1.5 * gap;
  const down = h <= below || (h > above && below >= above);
  card.style.maxHeight = `${down ? below : above}px`;
  const left = a.left + w > innerWidth - gap ? a.right - w : a.left;
  card.style.left = `${Math.max(gap, Math.min(left, innerWidth - w - gap))}px`;
  card.style.top = `${down ? a.bottom + gap / 2 : a.top - gap / 2 - card.offsetHeight}px`;
}

/** A popover whose stylesheet sets `--sheet: 1` (a bottom sheet on a phone) is placed by its CSS alone. */
const isSheet = (card: HTMLElement) => getComputedStyle(card).getPropertyValue("--sheet").trim() === "1";

/**
 * While `open`, keeps the top-layer popover `card` at `anchor` (see `place`), following it as the page
 * scrolls, the window resizes and fonts load. Give it the `.ms-popover` class, which hides it until it's placed.
 */
export function useAnchored(open: boolean, card: RefObject<HTMLElement | null>, anchor: RefObject<HTMLElement | null>) {
  const at = useCallback(() => {
    // A right click sets `data-at` (see openMenuAt): the menu opens at the cursor instead of at the button.
    const [x, y] = anchor.current?.dataset.at?.split(",").map(Number) ?? [];
    return x === undefined || y === undefined ? anchor.current?.getBoundingClientRect() : new DOMRect(x, y, 0, 0);
  }, [anchor]);
  useAnchoredAt(open, card, at);
}

/** Like useAnchored, at the box `at` gives (undefined while there's none), e.g. the caret's. */
export function useAnchoredAt(open: boolean, card: RefObject<HTMLElement | null>, at: () => DOMRect | undefined) {
  useEffect(() => {
    const c = card.current;
    if (!open || !c || !at()) return;
    const follow = () => {
      const a = at();
      if (!a) return;
      if (!isSheet(c)) return place(c, a);
      for (const prop of ["left", "top", "max-height"]) c.style.removeProperty(prop);
    };
    follow();
    c.dataset.placed = "";
    addEventListener("scroll", follow, { capture: true, passive: true });
    addEventListener("resize", follow);
    // Text in a font still loading reflows when it arrives, moving the anchor.
    let closed = false;
    void document.fonts.ready.then(() => closed || follow());
    return () => {
      closed = true;
      delete c.dataset.placed;
      removeEventListener("scroll", follow, { capture: true });
      removeEventListener("resize", follow);
    };
  }, [open, card, at]);
}
