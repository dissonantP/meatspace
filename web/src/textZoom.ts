import { trackActivePane, zoomActivePane } from "./paneZoom";
import { inTerminal } from "./shortcuts/shortcuts";
import { attachZoomGestures } from "./terminals/zoom";
import {
  currentTextSize,
  DEFAULT_TEXT_SIZE,
  nearestTextSize,
  setTextSize,
  stepTextSize,
  TEXT_SIZES,
  type TextSize,
} from "./textSize";

const MIN = Math.min(...Object.values(TEXT_SIZES));
const MAX = Math.max(...Object.values(TEXT_SIZES));
/** Px between neighbouring sizes; a mouse-wheel notch (100px of delta, as browsers zoom one step per notch) is one. */
const STEP = (MAX - MIN) / (Object.keys(TEXT_SIZES).length - 1);
const NOTCH = 100;

/** The running size a Ctrl+wheel delta moves `px` to. */
export function wheelPx(px: number, deltaY: number): number {
  return px - (deltaY / NOTCH) * STEP;
}

/** What Ctrl/Cmd plus `key` does to the size, or nothing for other keys. */
export function zoomKey(size: TextSize, key: string): TextSize | undefined {
  if (key === "+" || key === "=") return stepTextSize(size, 1);
  if (key === "-") return stepTextSize(size, -1);
  if (key === "0") return DEFAULT_TEXT_SIZE;
}

/**
 * Turns the browser's zoom gestures into the App's text size, so the page itself never zooms: Ctrl/Cmd + − 0 step
 * through the sizes, and pinch and Ctrl+wheel scale a running size that snaps to the nearest one. The terminal
 * zooms only its own text, so it's left alone.
 */
export function installTextZoom() {
  // The running size of a gesture, between the snapped sizes; it follows the size when that changes elsewhere.
  let px: number = TEXT_SIZES[currentTextSize()];
  const running = () => {
    if (nearestTextSize(px) !== currentTextSize()) px = TEXT_SIZES[currentTextSize()];
    return px;
  };
  const scaleTo = (next: number) => {
    px = Math.min(MAX, Math.max(MIN, next));
    setTextSize(nearestTextSize(px));
  };

  trackActivePane();
  window.addEventListener("keydown", (e) => {
    // The terminal zooms its own text.
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented || inTerminal(e)) return;
    // In the navigator or the space view the key zooms that pane alone; elsewhere (the top bar, a dialog) it zooms the whole App.
    if (zoomActivePane(e.key)) return e.preventDefault();
    const size = zoomKey(currentTextSize(), e.key);
    if (!size) return;
    e.preventDefault();
    setTextSize(size);
  });
  // Zoom here is px over MIN.
  attachZoomGestures(
    document.documentElement,
    () => running() / MIN,
    (z) => scaleTo(z * MIN),
    {
      capture: false,
      wheel: (z, deltaY) => wheelPx(z * MIN, deltaY) / MIN,
    },
  );
  // Safari pinches with its own gesture events as well; on a touch screen the touches above already scale.
  let gestureStart = px;
  const onGesture = (e: Event) => {
    if (inTerminal(e)) return;
    e.preventDefault();
    if (navigator.maxTouchPoints > 0) return;
    const scale = (e as Event & { scale: number }).scale;
    if (e.type === "gesturestart") gestureStart = running();
    else scaleTo(gestureStart * scale);
  };
  for (const type of ["gesturestart", "gesturechange"]) window.addEventListener(type, onGesture, { passive: false });
}
