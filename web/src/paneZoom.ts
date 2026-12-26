import { type CSSProperties, useSyncExternalStore } from "react";

/**
 * Two zooms: the frame's (the top bar, the sidebar, a space's header, tabs and address row, and the rest around the
 * content) and the content's (what a space's tab shows, on both sides when there are two), so Ctrl/Cmd + − 0 resize the
 * one the user last touched without the other. Each is a factor on --u (ui/tokens.css), so every size token under it
 * scales together. While Admin shows there is neither: the keys then set the whole App's text size, as its Appearance panel does.
 * Kept per browser in localStorage, under the names they had as the sidebar's and the space's.
 */
const KEYS = { frame: "meatspace.paneZoom.nav", content: "meatspace.paneZoom.space" };
export type PaneId = keyof typeof KEYS;
export const ZOOM_LEVELS = [0.75, 0.875, 1, 1.125, 1.25, 1.5, 1.75, 2];
export const DEFAULT_ZOOM = 1;

function saved(pane: PaneId): number {
  try {
    const v = Number(localStorage.getItem(KEYS[pane]));
    return ZOOM_LEVELS.includes(v) ? v : DEFAULT_ZOOM;
  } catch {
    return DEFAULT_ZOOM;
  }
}

const zooms: Record<PaneId, number> = { frame: saved("frame"), content: saved("content") };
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
    localStorage.setItem(KEYS[pane], String(zoom));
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
export const clearActivePane = () => {
  active = undefined;
};

const paneOf = (target: EventTarget | null): PaneId | undefined => {
  const el = target instanceof Element ? target.closest<HTMLElement>("[data-zoom-pane]") : null;
  return el?.dataset.zoomPane as PaneId | undefined;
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
export const zoomActivePane = (k: string): boolean => !!active && zoomPane(active, k);

/** Applies Ctrl/Cmd plus `k` to `pane`; whether that is a zoom key. */
export function zoomPane(pane: PaneId, k: string): boolean {
  const next = paneZoomKey(paneZoom(pane), k);
  if (next === undefined) return false;
  setPaneZoom(pane, next);
  for (const l of hintListeners) l(pane);
  return true;
}

/** A pane's zoom, as it changes. */
export function useZoom(pane: PaneId) {
  const zoom = () => zooms[pane];
  return useSyncExternalStore(subscribe, zoom, zoom);
}

/** The props that make an element a pane with its own zoom; inside another it needs the class `ms-pane` too. */
export function usePaneZoom(pane: PaneId) {
  const zoom = useZoom(pane);
  return { "data-zoom-pane": pane, style: { "--zoom": zoom } as CSSProperties };
}
