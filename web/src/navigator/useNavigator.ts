import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { isShellRoute, type NavMode, navigate, type Route, type ShellRoute, withNav } from "../route";
import { matches } from "../shortcuts/shortcuts";
import type { Space } from "../spaces/spaces";
import { isPhone } from "../ui/phone";
import { useExpanded } from "./expansion";
import { useNavFilter } from "./filter";

/** A page of the App's own that takes the open space's place. */
export type AppPage = "tracker" | "daily";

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
      if (!matches(e, "jumpToSearch") || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      jump();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [jump]);
  return { input, jump };
}

/**
 * Whether the navigator is open (remembered except on a phone) and its width (remembered). Its mode is in the URL, so reload
 * and Back keep it; changing it replaces the history entry rather than adding one. An address
 * with no place for the navigator opens Folders. On a phone the
 * navigator and the open space (or one of the App's pages) take turns: opening one shows it, and with none open the
 * navigator shows. Ctrl-K shows the navigator and focuses its search. Folders mode's expanded spaces and its filter are remembered.
 */
export function useNavigator(route: Route) {
  // What the navigator takes turns with on a phone: the open space, or one of the App's pages (by its path, which no space id is).
  const opened =
    route.view === "space"
      ? route.space
      : route.view === "tracker"
        ? `/tracker/${route.space ?? ""}`
        : route.view === "daily"
          ? "/daily"
          : route.view === "linked"
            ? `/linked/${route.machine}/${route.space}`
            : undefined;
  const mode: NavMode = (isShellRoute(route) && route.nav?.mode) || "folders";
  const [open, setOpen] = useState(() => (isPhone() ? !opened : (savedOpen() ?? true)));
  const [width, setWidthState] = useState(savedWidth);

  /** The route to a space, or with none, to no space. */
  const routeTo = useCallback(
    (id?: string): ShellRoute => {
      const nav = { mode };
      // The open space keeps its tab.
      const tab = id === opened && route.view === "space" ? route.tab : undefined;
      return id ? { view: "space", space: id, ...(tab && { tab }), nav } : { view: "home", nav };
    },
    [mode, opened, route],
  );

  const setMode = (to: NavMode) => navigate(withNav(route, { mode: to }), { replace: true });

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
  const expansion = useExpanded();
  const { filter, setFilter } = useNavFilter();

  const toggle = useCallback(() => setOpen((o) => !o), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!matches(e, "toggleSidebar")) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);
  /** Shows the navigator, at once, so its rows are there to focus. */
  const show = useCallback(() => flushSync(() => setOpen(true)), []);
  const setWidth = useCallback((w: number) => {
    setWidthState(w);
    try {
      localStorage.setItem(WIDTH_KEY, String(w));
    } catch {}
  }, []);
  /** Opens a space from the navigator, on `tab` if given. */
  const openSpace = (s: Space, tab?: string) => {
    navigate({ ...routeTo(s.id), ...(tab && { tab }) });
    if (isPhone()) setOpen(false);
  };

  const openLinked = ({ machine, space }: { machine: string; space: string }) => {
    navigate({ view: "linked", machine, space, nav: { mode } });
    if (isPhone()) setOpen(false);
  };

  const openPage = (view: AppPage) => {
    navigate({ view, nav: { mode } });
    if (isPhone()) setOpen(false);
  };

  /** On a phone the open navigator takes the whole screen, hiding the open space. */
  const coversSpace = open && isPhone();

  return {
    open,
    coversSpace,
    toggle,
    show,
    mode,
    setMode,
    openSpace,
    openPage,
    openLinked,
    routeTo,
    width,
    setWidth,
    searchInput,
    jumpToSearch,
    expansion,
    filter,
    setFilter,
  };
}

export type NavigatorState = ReturnType<typeof useNavigator>;
