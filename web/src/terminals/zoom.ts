// Copied from herdr's packages/web/src/chat-zoom.ts.
// Text zoom: a pinch (or Ctrl+wheel) over the terminal scales its text only, kept per browser.
export const ZOOM_MIN = 0.7;
export const ZOOM_MAX = 2.5;
export const TERMINAL_ZOOM_KEY = "meatspace.terminalZoom";
const WHEEL_SENSITIVITY = 0.01; // zoom factor per wheel-delta pixel

export function clampZoom(z: number): number {
  return Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) * 1000) / 1000;
}

export function wheelZoom(zoom: number, deltaY: number): number {
  return clampZoom(zoom * Math.exp(-deltaY * WHEEL_SENSITIVITY));
}

export function loadZoom(key: string): number {
  try {
    const n = Number(window.localStorage.getItem(key));
    return Number.isFinite(n) && n > 0 ? clampZoom(n) : 1;
  } catch {
    return 1;
  }
}

export function saveZoom(z: number, key: string): void {
  try {
    if (z === 1) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(z));
  } catch {
    // storage unavailable: the size just isn't remembered
  }
}

/** A point on screen, in client px. */
export type Point = { x: number; y: number };

/**
 * Two-finger pinch and Ctrl+wheel on `el` drive `apply` with the wanted zoom (unclamped). Non-passive listeners block
 * the browser's own page zoom over `el`. They capture by default, so they win over what's inside `el`; with
 * `capture: false` they leave a gesture alone that something inside has already taken. `wheel` maps a Ctrl+wheel
 * delta to the new zoom. With `pinch`, the fingers drive that instead of `apply`, and end it as they lift. Each is
 * told where on screen the gesture is. Returns the cleanup.
 */
export function attachZoomGestures(
  el: HTMLElement,
  current: () => number,
  apply: (zoom: number, at: Point) => void,
  {
    capture = true,
    wheel = wheelZoom,
    pinch,
  }: {
    capture?: boolean;
    wheel?: (zoom: number, deltaY: number) => number;
    pinch?: { move: (zoom: number, at: Point) => void; end: () => void };
  } = {},
): () => void {
  const dist = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
  const mid = (t: TouchList) => ({ x: (t[0]!.clientX + t[1]!.clientX) / 2, y: (t[0]!.clientY + t[1]!.clientY) / 2 });
  let start: { d: number; z: number } | null = null;
  let pinching = false;
  const onTouchStart = (e: TouchEvent) => {
    // Touches stay with the element they landed on: one a re-render takes out of the page is only heard there.
    e.target?.addEventListener("touchend", onTouchEnd as EventListener, { passive: true });
    e.target?.addEventListener("touchcancel", onTouchEnd as EventListener, { passive: true });
    // A third finger leaves a pinch under way as it was.
    if (!pinching) start = e.touches.length === 2 ? { d: dist(e.touches), z: current() } : null;
  };
  const onTouchMove = (e: TouchEvent) => {
    if (e.touches.length !== 2 || e.defaultPrevented) return;
    e.preventDefault();
    if (start === null) start = { d: dist(e.touches), z: current() };
    else if (start.d > 0) {
      pinching = true;
      (pinch?.move ?? apply)(start.z * (dist(e.touches) / start.d), mid(e.touches));
    }
  };
  const onTouchEnd = (e: TouchEvent) => {
    if (e.touches.length >= 2) return;
    start = null;
    if (pinching) pinch?.end();
    pinching = false;
  };
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey || e.defaultPrevented) return;
    e.preventDefault();
    apply(wheel(current(), e.deltaY), { x: e.clientX, y: e.clientY });
  };
  el.addEventListener("touchstart", onTouchStart, { passive: true, capture });
  el.addEventListener("touchmove", onTouchMove, { passive: false, capture });
  el.addEventListener("touchend", onTouchEnd, { passive: true, capture });
  el.addEventListener("touchcancel", onTouchEnd, { passive: true, capture });
  el.addEventListener("wheel", onWheel, { passive: false, capture });
  return () => {
    el.removeEventListener("touchstart", onTouchStart, { capture });
    el.removeEventListener("touchmove", onTouchMove, { capture });
    el.removeEventListener("touchend", onTouchEnd, { capture });
    el.removeEventListener("touchcancel", onTouchEnd, { capture });
    el.removeEventListener("wheel", onWheel, { capture });
  };
}
