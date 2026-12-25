import { type RefObject, useCallback, useEffect } from "react";
import "./anchor.css";

/**
 * Places `card` below `anchor`, or above it when it fits only there, or else on the side with more room,
 * as tall as that side allows. It lines up with the anchor's left edge, or its right edge near the
 * window's right, kept `gap` inside the viewport. A menu too tall to go above or below a finger goes beside it.
 */
export function place(card: HTMLElement, a: DOMRect) {
  const gap = Number.parseFloat(getComputedStyle(card).getPropertyValue("--sp-4"));
  card.style.maxHeight = "";
  const { offsetWidth: w, offsetHeight: h } = card;
  // The room on each side: half a gap from the anchor, a gap from the window's edge.
  const below = innerHeight - a.bottom - 1.5 * gap;
  const above = a.top - 1.5 * gap;
  // A finger's box (see pointBox) has height and no width.
  if (!a.width && a.height && h > Math.max(above, below)) return placeBeside(card, a, gap);
  const down = h <= below || (h > above && below >= above);
  card.style.maxHeight = `${down ? below : above}px`;
  const left = a.left + w > innerWidth - gap ? a.right - w : a.left;
  card.style.left = `${Math.max(gap, Math.min(left, innerWidth - w - gap))}px`;
  card.style.top = `${down ? a.bottom + gap / 2 : a.top - gap / 2 - card.offsetHeight}px`;
}

/** Beside the finger at `a`, at its right if it fits there, as tall as the window allows. */
function placeBeside(card: HTMLElement, a: DOMRect, gap: number) {
  card.style.maxHeight = `${innerHeight - 2 * gap}px`;
  const { offsetWidth: w, offsetHeight: h } = card;
  const half = a.height / 2;
  const left = a.left + half + w <= innerWidth - gap ? a.left + half : a.left - half - w;
  card.style.left = `${Math.max(gap, Math.min(left, innerWidth - w - gap))}px`;
  card.style.top = `${Math.max(gap, Math.min(a.top + half - h / 2, innerHeight - gap - h))}px`;
}

/** How far round a fingertip a menu opened by a long press stays clear. */
const FINGER = 24;

/** A popover whose stylesheet sets `--sheet: 1` (a bottom sheet on a phone) is placed by its CSS alone. */
const isSheet = (card: HTMLElement) => getComputedStyle(card).getPropertyValue("--sheet").trim() === "1";

/** What a menu opened at a point goes below or above: the point itself, or the finger on it. */
export function pointBox(x: number, y: number, finger: boolean) {
  const r = finger ? FINGER : 0;
  return new DOMRect(x, y - r, 0, 2 * r);
}

/**
 * While `open`, keeps the top-layer popover `card` at `anchor` (see `place`), following it as the page
 * scrolls, the window resizes and fonts load. Give it the `.ms-popover` class, which hides it until it's placed.
 */
export function useAnchored(open: boolean, card: RefObject<HTMLElement | null>, anchor: RefObject<HTMLElement | null>) {
  // Before the placing below: a menu opened at a point isn't a phone's sheet (menu.css).
  useEffect(() => {
    if (open) card.current?.toggleAttribute("data-point", !!anchor.current?.dataset.at);
  }, [open, card, anchor]);
  const at = useCallback(() => {
    // A right click sets `data-at` (see openMenuAt): the menu opens at the cursor instead of at the button.
    const [x, y] = anchor.current?.dataset.at?.split(",").map(Number) ?? [];
    if (x === undefined || y === undefined) return anchor.current?.getBoundingClientRect();
    return pointBox(x, y, matchMedia("(pointer: coarse)").matches);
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
