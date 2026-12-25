import { type RefObject, useEffect, useRef, useState } from "react";
import { type Box, dropIndex, edgeScroll, follow, shifts } from "./pinReorder";

type Drag = { key: string; from: number; to: number; dx: number; touch: boolean };
type Held = { keys: string[]; boxes: Box[]; from: number; start: number; x: number; touch: boolean; frame?: number };

/** Where `x` on the screen is in the strip's scrolled content. */
const inContent = (strip: HTMLElement, x: number) => x - strip.getBoundingClientRect().left + strip.scrollLeft;

/**
 * Reordering the pins by dragging along the strip, which scrolls while the drag is at its end. `keys` are the pins'
 * in order, one per `.ms-pin`. `onMove` hears the pin and the one whose place it takes.
 */
export function usePinDrag(
  strip: RefObject<HTMLElement | null>,
  keys: string[],
  onMove: (key: string, over: string) => void,
) {
  const held = useRef<Held>(undefined);
  const [drag, setDrag] = useState<Drag>();

  const show = () => {
    const h = held.current;
    if (!h || !strip.current) return;
    const at = inContent(strip.current, h.x);
    const to = dropIndex(at, h.boxes, h.from);
    const dx = h.touch ? follow(h.boxes, h.from, at - h.start) : (shifts(h.boxes, h.from, to)[h.from] ?? 0);
    setDrag({ key: h.keys[h.from] as string, from: h.from, to, dx, touch: h.touch });
  };
  const stopScrolling = () => {
    if (held.current?.frame !== undefined) cancelAnimationFrame(held.current.frame);
    if (held.current) held.current.frame = undefined;
  };
  const scroll = () => {
    const h = held.current;
    const node = strip.current;
    if (!h || !node) return;
    const { left, right } = node.getBoundingClientRect();
    const step = edgeScroll(h.x, left, right);
    if (step) {
      const before = node.scrollLeft;
      node.scrollLeft += step;
      if (node.scrollLeft !== before) show();
    }
    h.frame = requestAnimationFrame(scroll);
  };
  const end = () => {
    stopScrolling();
    held.current = undefined;
    setDrag(undefined);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only stops the frames when the strip goes.
  useEffect(() => stopScrolling, []);

  return {
    /** The drag under way, if its pin is still where it was picked up from. */
    drag: drag && keys[drag.from] === drag.key ? drag : undefined,
    /** How far the pin at `i` is moved over. */
    shift(i: number) {
      const h = held.current;
      if (!h || !drag) return 0;
      return i === drag.from ? drag.dx : (shifts(h.boxes, drag.from, drag.to)[i] ?? 0);
    },
    pick(key: string, x: number, touch: boolean) {
      const node = strip.current;
      if (!node) return;
      const boxes = [...node.querySelectorAll(":scope > .ms-pin")].map((el) => {
        const { left, width } = el.getBoundingClientRect();
        return { left: inContent(node, left), width };
      });
      stopScrolling();
      held.current = { keys, boxes, from: keys.indexOf(key), start: inContent(node, x), x, touch };
      // A mouse's drag shows once it moves: a change of the page during dragstart can cancel it.
      if (touch) show();
    },
    /** The pointer is at `x`; false when no pin of this strip is being dragged. */
    over(x: number) {
      const h = held.current;
      if (!h) return false;
      h.x = x;
      show();
      h.frame ??= requestAnimationFrame(scroll);
      return true;
    },
    /** The mouse left the strip: the pin would stay where it was. */
    leave() {
      if (!held.current) return;
      stopScrolling();
      setDrag(undefined);
    },
    drop(x: number) {
      const h = held.current;
      if (!h || !strip.current) return;
      const over = h.keys[dropIndex(inContent(strip.current, x), h.boxes, h.from)];
      const key = h.keys[h.from];
      end();
      if (key && over && key !== over) onMove(key, over);
    },
    end,
  };
}
