import { trackActivePane, zoomActivePane } from "./paneZoom";
import { inTerminal } from "./shortcuts/shortcuts";
import { attachZoomGestures, type Point } from "./terminals/zoom";
import {
  currentTextSize,
  DEFAULT_TEXT_SIZE,
  MAX_TEXT_SIZE,
  MIN_TEXT_SIZE,
  setTextSize,
  stepTextSize,
  TEXT_SIZE_STEP,
} from "./textSize";

/** A mouse-wheel notch, as browsers zoom one step per notch. */
const NOTCH = 100;

/** The size a Ctrl+wheel delta moves `px` to. */
export function wheelPx(px: number, deltaY: number): number {
  return px - (deltaY / NOTCH) * TEXT_SIZE_STEP;
}

/** What Ctrl/Cmd plus `key` does to the size, or nothing for other keys. */
export function zoomKey(size: number, key: string): number | undefined {
  if (key === "+" || key === "=") return stepTextSize(size, 1);
  if (key === "-") return stepTextSize(size, -1);
  if (key === "0") return DEFAULT_TEXT_SIZE;
}

/** The nearest thing above `el` that scrolls up and down. */
function scroller(el: Element | null): Element | null {
  for (; el; el = el.parentElement)
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  return null;
}

/** Sets the size with what's at `at` staying there, and a log that's at its end staying at its end. */
function resize(px: number, at: Point) {
  const el = document.elementFromPoint(at.x, at.y);
  const scroll = scroller(el);
  if (!el || !scroll) return setTextSize(px);
  const atEnd = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 1;
  const before = el.getBoundingClientRect();
  const within = before.height ? (at.y - before.top) / before.height : 0;
  setTextSize(px);
  const after = el.getBoundingClientRect();
  scroll.scrollTop = atEnd ? scroll.scrollHeight : scroll.scrollTop + after.top + within * after.height - at.y;
}

/**
 * Turns the browser's zoom gestures into the App's text size, so the page itself never zooms: Ctrl/Cmd + − 0 step
 * the size, and pinch and Ctrl+wheel set any size. The terminal zooms only its own text, so it's left alone.
 */
export function installTextZoom() {
  trackActivePane();
  window.addEventListener("keydown", (e) => {
    // The terminal zooms its own text.
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented || inTerminal(e)) return;
    // The key zooms the pane last touched, the frame or the content; with nothing touched yet, and in Admin, the whole App.
    if (zoomActivePane(e.key)) return e.preventDefault();
    const size = zoomKey(currentTextSize(), e.key);
    if (!size) return;
    e.preventDefault();
    setTextSize(size);
  });
  // A new size lays the whole page out again, too slow to follow fingers: a pinch scales what's drawn, and sets
  // the size as they lift.
  let pinched: { px: number; at: Point; drawn: HTMLElement[]; end: number; origin: number } | null = null;
  // What scrolls under the fingers is scaled inside its box, so the bars stay; with nothing to scroll, the App.
  const hold = (at: Point) => {
    const scroll = scroller(document.elementFromPoint(at.x, at.y));
    // A text box scrolls too, with nothing in it to scale.
    const drawn = (scroll?.children.length ? [...scroll.children] : [document.getElementById("root")]) as HTMLElement[];
    for (const el of drawn) {
      const box = el.getBoundingClientRect();
      el.style.transformOrigin = `${at.x - box.left}px ${at.y - box.top}px`;
    }
    const last = drawn[drawn.length - 1] as HTMLElement;
    return {
      px: currentTextSize(),
      at,
      drawn,
      end: last.offsetHeight,
      origin: at.y - last.getBoundingClientRect().top,
    };
  };
  attachZoomGestures(document.documentElement, currentTextSize, resize, {
    capture: false,
    wheel: wheelPx,
    pinch: {
      move: (to, at) => {
        pinched ??= hold(at);
        pinched.px = Math.min(MAX_TEXT_SIZE, Math.max(MIN_TEXT_SIZE, to));
        const scale = pinched.px / currentTextSize();
        for (const el of pinched.drawn) el.style.transform = `scale(${scale})`;
        // Drawn smaller it would end higher, and a log read near its end would be pulled down to it.
        const last = pinched.drawn[pinched.drawn.length - 1] as HTMLElement;
        const { end, origin } = pinched;
        last.style.minHeight = scale < 1 ? `${origin + (end - origin) / scale}px` : "";
      },
      end: () => {
        if (!pinched) return;
        for (const el of pinched.drawn) el.style.transform = el.style.transformOrigin = el.style.minHeight = "";
        resize(pinched.px, pinched.at);
        pinched = null;
      },
    },
  });
  // Safari pinches with its own gesture events as well; on a touch screen the touches above already scale.
  let gestureStart = currentTextSize();
  const onGesture = (e: Event) => {
    if (inTerminal(e)) return;
    e.preventDefault();
    if (navigator.maxTouchPoints > 0) return;
    if (e.type === "gesturestart") gestureStart = currentTextSize();
    else setTextSize(gestureStart * (e as Event & { scale: number }).scale);
  };
  for (const type of ["gesturestart", "gesturechange"]) window.addEventListener(type, onGesture, { passive: false });
}
