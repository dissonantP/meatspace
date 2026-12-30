import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { lastChat } from "../shell/lastPlace";
import type { Pin, PinsState } from "../shell/pins";
import { matches } from "../shortcuts/shortcuts";
import type { Space, Spaces } from "../spaces/spaces";
import { treeRows } from "./FolderTree";
import { isFiltering } from "./filter";
import { sameMachine } from "./machines";
import type { NavigatorState } from "./useNavigator";

type Entry = { space: Space; tab?: string };

/** The sidebar's space rows on screen, or nothing when it isn't showing. */
const rowButtons = () => [...document.querySelectorAll<HTMLElement>(".ms-navigator .ms-nav-list .ms-row-open")];

/** The one of `length` rows `step` from `at`, not past the ends; from none, the first going down and the last going up. */
export const stepped = (at: number, step: number, length: number) =>
  at < 0 ? (step > 0 ? 0 : length - 1) : Math.min(length - 1, Math.max(0, at + step));

/** The space rows the sidebar shows, or would if it's closed. */
function listed(data: Spaces, nav: NavigatorState, pins: PinsState, headed: boolean): Entry[] {
  if (nav.mode === "pinned") return pins.shown(data).map(({ space, pin }) => ({ space, tab: pin.tab }));
  return treeRows(data, nav.expansion.expanded, nav.filter, headed).map((r) => ({ space: r.space }));
}

/** Where the open space is in `rows`: its own row (of the open tab, if pinned), or the nearest space above it. */
function openAt(rows: Entry[], data: Spaces, open: Pin | undefined): number {
  const space = data.space(open?.space);
  if (!space) return -1;
  const own = rows.findIndex((r) => r.space.id === space.id && (!r.tab || r.tab === open?.tab));
  const at = own >= 0 ? own : rows.findIndex((r) => r.space.id === space.id);
  if (at >= 0) return at;
  const above = data
    .ancestorsOf(space)
    .filter((a) => sameMachine(a, space))
    .map((a) => a.id);
  return rows.findLastIndex((r) => above.includes(r.space.id));
}

/** Opens the space above or below the open one, among the rows the sidebar shows. Nothing is expanded. */
function move(
  step: number,
  data: Spaces,
  nav: NavigatorState,
  pins: PinsState,
  open: Pin | undefined,
  headed: boolean,
) {
  const rows = listed(data, nav, pins, headed);
  const at = openAt(rows, data, open);
  const to = stepped(at, step, rows.length);
  const next = rows[to];
  if (!next || to === at) return;
  // The focus follows in the sidebar; elsewhere it stays.
  const buttons = rowButtons();
  // A space's row says which it is; a pin's doesn't, and pins are all the list has in Pinned mode.
  const button =
    nav.mode === "pinned" ? buttons[to] : buttons.find((b) => b.closest(`[data-drop-id="${next.space.id}"]`));
  if (buttons.includes(document.activeElement as HTMLElement)) button?.focus();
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

/**
 * Puts the cursor after what's written in the open space's message box, going to its Chat first; with no space open
 * (the tracker, Admin), in the space you were last in. A box that can't be typed in takes no focus.
 */
function focusComposer(data: Spaces, nav: NavigatorState, open: Pin | undefined) {
  const space = data.space(open?.space ?? lastChat(data).space);
  if (!space) return;
  // Shown at once, so the box is there to focus. A phone's sidebar is over the space until it's opened.
  if (open?.tab !== "chat" || nav.coversSpace) flushSync(() => nav.openSpace(space, "chat"));
  const box = document.querySelector<HTMLTextAreaElement>(
    '.ms-space-body[data-tab="chat"] .ms-composer > .ms-message-box textarea',
  );
  box?.focus();
  box?.setSelectionRange(box.value.length, box.value.length);
}

/** Expands the open space's subspaces in the sidebar, or collapses them. */
function toggleChildren(data: Spaces, nav: NavigatorState, open: Pin | undefined) {
  // With a filter on everything shows expanded, so there is nothing to show or hide.
  const space = data.space(open?.space);
  const hasUnder = space && data.childrenOf(space.id).some((c) => sameMachine(c, space));
  if (nav.mode === "folders" && !isFiltering(nav.filter) && open && hasUnder)
    nav.expansion.setOpen(open.space, !nav.expansion.expanded.has(open.space));
}

/**
 * The shortcuts for getting about: the previous and next space, expanding the open one, focusing the sidebar or the
 * message box. They're
 * taken before whatever has the focus sees them (a message box, an editor), though not from the terminal or a dialog.
 */
export function useNavShortcuts(
  data: Spaces,
  nav: NavigatorState,
  pins: PinsState,
  open: Pin | undefined,
  /** Linked Meatspaces are listed, so this one's machines have headers. */
  linked: boolean,
) {
  const latest = useRef({ data, nav, pins, open, linked });
  latest.current = { data, nav, pins, open, linked };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { data, nav, pins, open, linked } = latest.current;
      const moves = !pickingMatch();
      const run =
        moves && matches(e, "prevSpace")
          ? () => move(-1, data, nav, pins, open, linked)
          : moves && matches(e, "nextSpace")
            ? () => move(1, data, nav, pins, open, linked)
            : matches(e, "toggleChildren")
              ? () => toggleChildren(data, nav, open)
              : matches(e, "focusSidebar")
                ? () => focusSidebar(nav)
                : matches(e, "focusComposer")
                  ? () => focusComposer(data, nav, open)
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
