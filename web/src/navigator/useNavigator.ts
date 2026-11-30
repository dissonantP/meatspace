import { HOME_SPACE_ID } from "@meatspace/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  isShellRoute,
  type NavMode,
  type NavPlace,
  navAt,
  navigate,
  type Route,
  type ShellRoute,
  withNav,
} from "../route";
import { jumpsToSearch } from "../shortcuts/shortcuts";
import type { Space, Spaces } from "../spaces/spaces";
import { isPhone } from "../ui/phone";
import { useExpanded } from "./expansion";

const WIDTH_KEY = "meatspace.navigatorWidth";
const OPEN_KEY = "meatspace.navigatorOpen";

/** The width the user dragged the navigator to, in px, or undefined for the default. */
function savedWidth(): number | undefined {
  try {
    const w = Number(localStorage.getItem(WIDTH_KEY));
    return w > 0 ? w : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the navigator was showing when you left, or undefined if it was never toggled. */
function savedOpen(): boolean | undefined {
  try {
    const open = localStorage.getItem(OPEN_KEY);
    return open === null ? undefined : open === "true";
  } catch {
    return undefined;
  }
}

/**
 * Ctrl-K (Cmd-K) shows the navigator and focuses its search field, the input the returned ref is given to.
 */
function useJumpToSearch(setOpen: (open: boolean) => void) {
  const input = useRef<HTMLInputElement>(null);
  const jump = useCallback(() => {
    // Shown first, so the field is there to focus.
    flushSync(() => setOpen(true));
    input.current?.focus();
    input.current?.select();
  }, [setOpen]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!jumpsToSearch(e)) return;
      e.preventDefault();
      jump();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [jump]);
  return { input, jump };
}

/** The root that shows a space once it's opened: the space itself when it has subspaces, else its parent. */
const rootFor = (s: Space) => (s.children.length ? s.id : s.parent);

/**
 * Where the navigator goes to show `s`: where it is if it shows it already (and `raise` isn't asked for), else to `s`.
 * No root is Home.
 */
function placeFor({ mode, root }: NavPlace, s?: Space, raise = false) {
  const at = root ?? HOME_SPACE_ID;
  return s && (raise || (s.id !== at && s.parent !== at)) ? navAt(mode, rootFor(s)) : navAt(mode, root);
}

/**
 * Whether the navigator is open (remembered except on a phone) and its width (remembered). Its mode and root space
 * (undefined for Home) are in the URL, so reload and Back keep them; browsing the navigator
 * replaces the history entry rather than adding one. Opening a space where the navigator isn't
 * showing it (from the dock or a link) moves the navigator to it, and an address with no place
 * for the navigator shows the open space. On a phone the
 * navigator and the open space take turns: opening a space shows it, and with none open the
 * navigator shows. Ctrl-K shows the navigator and focuses its search. Folders mode's expanded spaces are remembered.
 */
export function useNavigator(spaces: Spaces, route: Route) {
  const opened = route.view === "space" ? route.space : undefined;
  const given = isShellRoute(route) && route.nav;
  const { mode, root } = given || placeFor(navAt("columns"), spaces.space(opened));
  const [open, setOpen] = useState(() => (isPhone() ? !opened : (savedOpen() ?? true)));
  const [width, setWidthState] = useState(savedWidth);

  /** The route to a space (or with none, to no space), with the navigator moved to show it if it doesn't already. */
  const routeTo = useCallback(
    (id?: string, raise = false): ShellRoute => {
      const nav = placeFor(navAt(mode, root), spaces.space(id), raise);
      // The open space keeps its tab.
      const tab = id === opened && route.view === "space" ? route.tab : undefined;
      return id ? { view: "space", space: id, ...(tab && { tab }), nav } : { view: "home", nav };
    },
    [spaces, mode, root, opened, route],
  );

  const setRoot = (to?: string) => navigate(withNav(route, navAt(mode, to)), { replace: true });
  const setMode = (to: NavMode) => navigate(withNav(route, navAt(to, root)), { replace: true });

  // Opening another space (not the one the App opened on) takes the phone's screen.
  const shown = useRef(opened);
  useEffect(() => {
    if (shown.current === opened) return;
    shown.current = opened;
    if (isPhone()) setOpen(!opened);
  }, [opened]);
  // On a phone it follows the open space instead.
  useEffect(() => {
    try {
      if (!isPhone()) localStorage.setItem(OPEN_KEY, String(open));
    } catch {}
  }, [open]);

  const { input: searchInput, jump: jumpToSearch } = useJumpToSearch(setOpen);
  const expansion = useExpanded(spaces, opened);

  const toggle = useCallback(() => setOpen((o) => !o), []);
  const setWidth = useCallback((w: number) => {
    setWidthState(w);
    try {
      localStorage.setItem(WIDTH_KEY, String(w));
    } catch {}
  }, []);
  /**
   * Opens a space from the navigator, on `tab` if given. One with subspaces becomes the root; one without leaves
   * the navigator where it is, unless it isn't showing it (e.g. a search match).
   */
  const openSpace = (s: Space, tab?: string) => {
    navigate({ ...routeTo(s.id, s.children.length > 0), ...(tab && { tab }) });
    if (isPhone()) setOpen(false);
  };

  /** On a phone the open navigator takes the whole screen, hiding the open space. */
  const coversSpace = open && isPhone();

  return {
    open,
    coversSpace,
    toggle,
    root,
    mode,
    setRoot,
    setMode,
    openSpace,
    routeTo,
    width,
    setWidth,
    searchInput,
    jumpToSearch,
    expansion,
  };
}

export type NavigatorState = ReturnType<typeof useNavigator>;
