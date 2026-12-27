import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { wheelSideways } from "./sideways";
import "./tabs.css";

export type Tab<T extends string> = { value: T; label: string };

/** A tab's id, which its panel is labelled by. */
export const tabId = (panel: string, value: string) => `${panel}-${value}`;

/** Where a scrolled strip still has tabs out of view. */
export type Hidden = "none" | "end" | "start" | "both";

export function hiddenSides(el: HTMLElement): Hidden {
  const before = el.scrollLeft > 0;
  // Rounding leaves a fraction of a pixel at the end.
  const after = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  return before && after ? "both" : before ? "start" : after ? "end" : "none";
}

/** Scrolls a strip so its current tab, with its actions, is in view. */
function reveal(strip: HTMLElement) {
  const tab = strip.querySelector('[aria-selected="true"]');
  (tab?.closest(".ms-tab-with-actions") ?? tab)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

/**
 * A strip of tabs, the current one underlined. It scrolls sideways when they don't fit, fading the edge
 * that has more, and keeps the current tab in view. One Tab stop; the arrow keys, Home and End move between tabs. `panel` is the id of the
 * element the tabs control; label it with `tabId(panel, value)`. `actions` gives a tab its own controls
 * (e.g. rename and close), right after it.
 */
export function Tabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
  panel,
  actions,
}: {
  /** The strip's accessible name. */
  label: string;
  tabs: Tab<T>[];
  value: T;
  onChange: (value: T) => void;
  panel: string;
  actions?: (value: T) => ReactNode;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState<Hidden>("none");
  const measure = useCallback(() => {
    if (strip.current) setHidden(hiddenSides(strip.current));
  }, []);

  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    // The strip and its tabs: tabs that lay out after it (their font loading) change what's hidden too.
    const observer = new ResizeObserver(() => {
      reveal(el);
      measure();
    });
    observer.observe(el);
    for (const tab of el.children) observer.observe(tab);
    return () => observer.disconnect();
  }, [measure]);
  // Tabs coming or going change what's hidden without resizing the strip.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the tabs change.
  useEffect(measure, [measure, tabs.length]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each tab that's picked, however it was.
  useEffect(() => {
    if (strip.current) reveal(strip.current);
  }, [value]);

  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = tabs.findIndex((t) => t.value === value);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length];
    if (!next) return;
    onChange(next.value);
    strip.current?.querySelector<HTMLElement>(`[data-tab="${next.value}"]`)?.focus();
  };

  return (
    <div
      ref={strip}
      className="ms-tabs"
      role="tablist"
      aria-label={label}
      data-hidden={hidden}
      onScroll={measure}
      onWheel={wheelSideways}
      onKeyDown={key}
    >
      {tabs.map((t) => {
        const tab = (
          <button
            key={t.value}
            type="button"
            role="tab"
            id={tabId(panel, t.value)}
            data-tab={t.value}
            aria-selected={t.value === value}
            aria-controls={panel}
            tabIndex={t.value === value ? 0 : -1}
            onClick={() => onChange(t.value)}
          >
            {t.label}
          </button>
        );
        const own = actions?.(t.value);
        if (!own) return tab;
        return (
          <span key={t.value} className="ms-tab-with-actions" data-current={t.value === value || undefined}>
            {tab}
            {own}
          </span>
        );
      })}
    </div>
  );
}
