import { useSyncExternalStore } from "react";

/**
 * The UI's text size, kept per device (phone and desktop differ). Every size token is in rem, so the
 * root font size scales the whole UI: type, controls, rows and columns.
 */
export const MIN_TEXT_SIZE = 12;
export const MAX_TEXT_SIZE = 22;
export const DEFAULT_TEXT_SIZE = 18;
/** Px a key, a button or a wheel notch moves the size by. */
export const TEXT_SIZE_STEP = 2;
const KEY = "meatspace.textSize";
/** Sizes saved by name, before any size could be saved. */
const NAMED: Record<string, number> = { small: 16, medium: 18, large: 20, larger: 22 };

const clampTextSize = (px: number) => Math.round(Math.min(MAX_TEXT_SIZE, Math.max(MIN_TEXT_SIZE, px)) * 1000) / 1000;

export function savedTextSize(): number {
  try {
    const v = localStorage.getItem(KEY) ?? "";
    const px = Object.hasOwn(NAMED, v) ? (NAMED[v] as number) : Number(v);
    return px > 0 ? clampTextSize(px) : DEFAULT_TEXT_SIZE;
  } catch {
    return DEFAULT_TEXT_SIZE;
  }
}

let current: number = DEFAULT_TEXT_SIZE;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function applyTextSize(px: number) {
  current = px;
  document.documentElement.style.fontSize = `${px}px`;
  for (const l of listeners) l();
}

export function setTextSize(px: number) {
  const next = clampTextSize(px);
  if (next === current) return;
  applyTextSize(next);
  try {
    localStorage.setItem(KEY, String(next));
  } catch {}
}

export function currentTextSize(): number {
  return current;
}

/** The text size as it changes, from Settings or a zoom. */
export function useTextSize(): number {
  return useSyncExternalStore(subscribe, currentTextSize);
}

/** The size `by` steps from `size`, stopping at the smallest and largest. */
export function stepTextSize(size: number, by: number): number {
  return clampTextSize(size + by * TEXT_SIZE_STEP);
}
