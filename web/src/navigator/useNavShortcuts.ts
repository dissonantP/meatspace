import { useEffect, useRef } from "react";
import type { Pin, PinsState } from "../shell/pins";
import { matches } from "../shortcuts/shortcuts";
import type { Space, Spaces } from "../spaces/spaces";
import { treeRows } from "./FolderTree";
import { isFiltering } from "./filter";
import type { NavigatorState } from "./useNavigator";

type Entry = { space: Space; tab?: string };

/** The sidebar's space rows on screen, or nothing when it isn't showing. */
const rowButtons = () => [...document.querySelectorAll<HTMLElement>(".ms-navigator .ms-nav-list .ms-row-open")];

/** The one of `length` rows `step` from `at`, not past the ends; from none, the first going down and the last going up. */
export const stepped = (at: number, step: number, length: number) =>
  at < 0 ? (step > 0 ? 0 : length - 1) : Math.min(length - 1, Math.max(0, at + step));

/** The space rows the sidebar shows, or would if it's closed. */
function listed(data: Spaces, nav: NavigatorState, pins: PinsState): Entry[] {
  if (nav.mode === "pinned") return pins.shown(data).map(({ space, pin }) => ({ space, tab: pin.tab }));
  const home = data.spaces?.[0];
  return home ? treeRows(data, home, nav.expansion.expanded, nav.filter).map((r) => ({ space: r.space })) : [];
}

/** Where the open space is in `rows`: its own row (of the open tab, if pinned), or the nearest space above it. */
function openAt(rows: Entry[], data: Spaces, open: Pin | undefined): number {
  const space = data.space(open?.space);
  if (!space) return -1;
  const own = rows.findIndex((r) => r.space.id === space.id && (!r.tab || r.tab === open?.tab));
  const at = own >= 0 ? own : rows.findIndex((r) => r.space.id === space.id);
  if (at >= 0) return at;
  const above = data.ancestorsOf(space).map((a) => a.id);
  return rows.findLastIndex((r) => above.includes(r.space.id));
}

/** Opens the space above or below the open one, among the rows the sidebar shows. Nothing is expanded. */
function move(step: number, data: Spaces, nav: NavigatorState, pins: PinsState, open: Pin | undefined) {
  const rows = listed(data, nav, pins);
  const at = openAt(rows, data, open);
  const to = stepped(at, step, rows.length);
  const next = rows[to];
  if (!next || to === at) return;
  // The focus follows in the sidebar; elsewhere it stays.
  const buttons = rowButtons();
  if (buttons.includes(document.activeElement as HTMLElement)) buttons[to]?.focus();
  nav.openSpace(next.space, next.tab);
}

/** Whether the focus is in the search with its matches showing, where Up and Down pick among those. */
const pickingMatch = () => document.activeElement?.matches('.ms-search input[aria-expanded="true"]');

/** Shows the sidebar and focuses the open space's row, or the first. */
function focusSidebar(nav: NavigatorState) {
  nav.show();
  const buttons = rowButtons();
  const current = buttons.find((b) => b.getAttribute("aria-current") === "true") ?? buttons[0];
  current?.focus({ focusVisible: true } as FocusOptions);
}

/** Expands the open space's subspaces in the sidebar, or collapses them. */
function toggleChildren(data: Spaces, nav: NavigatorState, open: Pin | undefined) {
  // With a filter on everything shows expanded, so there is nothing to show or hide.
  if (nav.mode === "folders" && !isFiltering(nav.filter) && open && data.childrenOf(open.space).length)
    nav.expansion.setOpen(open.space, !nav.expansion.expanded.has(open.space));
}

/**
 * The sidebar's shortcuts: the previous and next space, expanding the open one, and focusing the sidebar. They're
 * taken before whatever has the focus sees them (a message box, an editor), though not from the terminal or a dialog.
 */
export function useNavShortcuts(data: Spaces, nav: NavigatorState, pins: PinsState, open: Pin | undefined) {
  const latest = useRef({ data, nav, pins, open });
  latest.current = { data, nav, pins, open };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { data, nav, pins, open } = latest.current;
      const moves = !pickingMatch();
      const run =
        moves && matches(e, "prevSpace")
          ? () => move(-1, data, nav, pins, open)
          : moves && matches(e, "nextSpace")
            ? () => move(1, data, nav, pins, open)
            : matches(e, "toggleChildren")
              ? () => toggleChildren(data, nav, open)
              : matches(e, "focusSidebar")
                ? () => focusSidebar(nav)
                : undefined;
      if (!run || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      e.stopPropagation();
      run();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
