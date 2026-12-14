import { type CSSProperties, useSyncExternalStore } from "react";

/**
 * A zoom of its own for each of the two panes, the navigator (the sidebar) and the space view (the chat and its tabs), so
 * Ctrl/Cmd + − 0 resize the one the user last touched without the other. It is a factor on the pane's --u (ui/tokens.css), so
 * every size token inside the pane scales together. Kept per browser in localStorage, one key per pane.
 */
export const PANES = ["nav", "space"] as const;
export type PaneId = (typeof PANES)[number];
export const ZOOM_LEVELS = [0.75, 0.875, 1, 1.125, 1.25, 1.5, 1.75, 2];
export const DEFAULT_ZOOM = 1;
const key = (pane: PaneId) => `meatspace.paneZoom.${pane}`;

function saved(pane: PaneId): number {
  try {
    const v = Number(localStorage.getItem(key(pane)));
    return ZOOM_LEVELS.includes(v) ? v : DEFAULT_ZOOM;
  } catch {
    return DEFAULT_ZOOM;
  }
}

const zooms: Record<PaneId, number> = { nav: saved("nav"), space: saved("space") };
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const paneZoom = (pane: PaneId) => zooms[pane];

export function setPaneZoom(pane: PaneId, zoom: number) {
  if (zoom === zooms[pane]) return;
  zooms[pane] = zoom;
  try {
    localStorage.setItem(key(pane), String(zoom));
  } catch {}
  for (const l of listeners) l();
}

/** What Ctrl/Cmd plus `key` does to a pane's zoom, or nothing for other keys. */
export function paneZoomKey(zoom: number, k: string): number | undefined {
  const i = ZOOM_LEVELS.indexOf(zoom);
  if (k === "+" || k === "=") return ZOOM_LEVELS[Math.min(ZOOM_LEVELS.length - 1, i + 1)];
  if (k === "-") return ZOOM_LEVELS[Math.max(0, i - 1)];
  if (k === "0") return DEFAULT_ZOOM;
}

/** The pane the user last interacted with (focus or pointer-down), if the last one was in a pane at all. */
let active: PaneId | undefined;
export const activePane = () => active;

const paneOf = (target: EventTarget | null): PaneId | undefined => {
  const el = target instanceof Element ? target.closest<HTMLElement>("[data-zoom-pane]") : null;
  return el ? (el.dataset.zoomPane as PaneId) : undefined;
};

/** Starts following which pane was touched last. */
export function trackActivePane() {
  const set = (e: Event) => {
    active = paneOf(e.target);
  };
  document.addEventListener("pointerdown", set, true);
  document.addEventListener("focusin", set, true);
}

const hintListeners = new Set<(pane: PaneId) => void>();
export const onZoomed = (l: (pane: PaneId) => void) => {
  hintListeners.add(l);
  return () => hintListeners.delete(l);
};

/** Applies Ctrl/Cmd plus `k` to the active pane; whether it was one. */
export function zoomActivePane(k: string): boolean {
  if (!active) return false;
  const next = paneZoomKey(paneZoom(active), k);
  if (next === undefined) return false;
  setPaneZoom(active, next);
  for (const l of hintListeners) l(active);
  return true;
}

/** The props that make an element a pane with its own zoom. */
export function usePaneZoom(pane: PaneId) {
  const zoom = useSyncExternalStore(subscribe, () => zooms[pane]);
  return {
    className: "ms-pane",
    "data-zoom-pane": pane,
    zoom,
    style: { "--zoom": zoom } as CSSProperties,
  };
}
