import { HOME_SPACE_ID } from "@meatspace/shared";
import { useEffect } from "react";
import { here, href, isRestored, isShellRoute, navigate, parse, type Route, restoreTo } from "../route";
import type { Spaces } from "../spaces/spaces";

const KEY = "meatspace.place";
const SPACE_KEY = "meatspace.lastSpace";

type SpaceRoute = Extract<Route, { view: "space" }>;

/** Where the App opens when there's nowhere to come back to. */
const HOME: SpaceRoute = { view: "space", space: HOME_SPACE_ID };

/**
 * Keeps where you are in the App (the open space and its tab, and the navigator's place), per
 * browser. A space that doesn't exist (a bad link, or deleted) isn't a place to come back to; if
 * it's the place the App came back to, the App opens Home instead.
 */
export function useLastPlace(route: Route, spaces: Spaces) {
  // Until the spaces load, no space is known to exist.
  const unknown = route.view === "space" && !spaces.space(route.space);
  const gone = unknown && !!spaces.spaces;
  useEffect(() => {
    if (gone && isRestored()) navigate(HOME, { replace: true });
    // Only the App's own places; the old views' addresses are on their way out.
    if (!isShellRoute(route) || unknown) return;
    try {
      // Without a link's Site page: reopened, the site comes back to where it was left, scroll and all.
      localStorage.setItem(KEY, href(route.view === "space" ? { ...route, page: undefined } : route));
      if (route.view !== "space") return;
      // This window's own, and for one that has none yet, any window's.
      for (const store of [sessionStorage, localStorage]) store.setItem(SPACE_KEY, route.space);
    } catch {}
  }, [route, unknown, gone]);
}

/**
 * Opening the App at its bare address takes you back to where you last were, or to Home with
 * nowhere to come back to. Call before the first render.
 */
export function restoreLastPlace() {
  if (here() !== "/" || location.hash) return;
  restoreTo(lastAddress());
}

/** Where you last were in the App's spaces, or Home. */
export const lastPlace = (): Route => parse(lastAddress());

/** The chat of the space you were last in, or Home's if it's gone. */
export function lastChat(spaces: Spaces): SpaceRoute {
  let last: string | null = null;
  try {
    last = sessionStorage.getItem(SPACE_KEY) ?? localStorage.getItem(SPACE_KEY);
  } catch {}
  return last && spaces.space(last) ? { view: "space", space: last } : HOME;
}

function lastAddress() {
  try {
    return localStorage.getItem(KEY) ?? href(HOME);
  } catch {
    return href(HOME);
  }
}
