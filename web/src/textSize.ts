import { useSyncExternalStore } from "react";

/**
 * The UI's text size, kept per device (phone and desktop differ). Every size token is in rem, so the
 * root font size scales the whole UI: type, controls, rows and columns.
 */
export const TEXT_SIZES = { small: 16, medium: 18, large: 20, larger: 22 } as const;
export type TextSize = keyof typeof TEXT_SIZES;
const KEY = "meatspace.textSize";
export const DEFAULT_TEXT_SIZE: TextSize = "medium";
const ORDER = Object.keys(TEXT_SIZES) as TextSize[];

export function savedTextSize(): TextSize {
  try {
    const v = localStorage.getItem(KEY);
    return v && Object.hasOwn(TEXT_SIZES, v) ? (v as TextSize) : DEFAULT_TEXT_SIZE;
  } catch {
    return DEFAULT_TEXT_SIZE;
  }
}

let current: TextSize = DEFAULT_TEXT_SIZE;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function applyTextSize(size: TextSize) {
  current = size;
  document.documentElement.style.fontSize = `${TEXT_SIZES[size]}px`;
  for (const l of listeners) l();
}

export function setTextSize(size: TextSize) {
  if (size === current) return;
  applyTextSize(size);
  try {
    localStorage.setItem(KEY, size);
  } catch {}
}

export function currentTextSize(): TextSize {
  return current;
}

/** The text size as it changes, from Settings or a zoom. */
export function useTextSize(): TextSize {
  return useSyncExternalStore(subscribe, currentTextSize);
}

/** The size `by` steps from `size`, stopping at the smallest and largest. */
export function stepTextSize(size: TextSize, by: number): TextSize {
  const i = ORDER.indexOf(size) + by;
  return ORDER[Math.min(ORDER.length - 1, Math.max(0, i))] as TextSize;
}

/** The size nearest `px`. */
export function nearestTextSize(px: number): TextSize {
  return ORDER.reduce((a, b) => (Math.abs(TEXT_SIZES[b] - px) < Math.abs(TEXT_SIZES[a] - px) ? b : a));
}
