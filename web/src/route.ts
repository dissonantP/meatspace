import { useEffect, useMemo, useState } from "react";

/**
 * Where the Files tab is: All (the default) or Site (the site folder) with a file open or none, or
 * Docs with a doc or a docs folder open. In the URL after `files`: `site` or `all` (then the file's
 * path in the space's folder), `docs`, or `d/` or `f/` and the doc's or folder's name, each part
 * encoded on its own. Plain `files` is All with nothing open.
 */
export type FilesPlace = { view: "docs"; doc?: string; folder?: string } | { view: "site" | "all"; file?: string };

/** Where the Files tab opens: All, with nothing open. */
export const FILES_START: FilesPlace = { view: "all" };

const filesOf = ([word, ...rest]: string[]): FilesPlace => {
  const name = rest.map(dec).join("/");
  if (word === "all" || word === "site") return name ? { view: word, file: name } : { view: word };
  if (word === "d" && name) return { view: "docs", doc: name };
  if (word === "f" && name) return { view: "docs", folder: name };
  if (word === "docs") return { view: "docs" };
  return FILES_START;
};
const filesPath = (f: FilesPlace) => {
  const name = f.view === "docs" ? (f.doc ?? f.folder) : f.file;
  if (f.view === "all" && !name) return "";
  const word = f.view !== "docs" ? f.view : f.doc ? "d" : f.folder ? "f" : "docs";
  return `/${word}${name ? `/${name.split("/").map(enc).join("/")}` : ""}`;
};

/** The navigator's modes. */
export const NAV_MODES = ["folders", "pinned"] as const;
export type NavMode = (typeof NAV_MODES)[number];
/** Where the navigator is: its mode. In the query, beside the App's own place. */
export type NavPlace = { mode: NavMode };

const navOf = (search: string): NavPlace | undefined => {
  const mode = NAV_MODES.find((m) => m === new URLSearchParams(search).get("mode"));
  return mode && { mode };
};
const navQuery = (nav?: NavPlace) => (nav ? `?${new URLSearchParams({ ...nav })}` : "");

/**
 * Where you are, as the URL says it: Home, a space on one of its tabs, Admin, or Debug. Admin with no section shows
 * its first one (a phone shows the list of sections on its own).
 */
export type Route =
  | { view: "home"; nav?: NavPlace }
  | {
      view: "space";
      space: string;
      tab?: string;
      files?: FilesPlace;
      /** The terminal open in the Terminals tab, after `terminals` in the URL. */
      terminal?: string;
      nav?: NavPlace;
      /** `?embed=1`: just the space's chat, for a frame (see Embed). */
      embed?: true;
    }
  /** Admin, on one of its sections (an id `admin/sections` knows). */
  | { view: "admin"; section?: string; item?: string }
  | { view: "debug" };

const enc = encodeURIComponent;
const dec = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** A view of the App's own shell, which the navigator sits beside. */
export type ShellRoute = Extract<Route, { view: "home" | "space" }>;
export const isShellRoute = (r: Route): r is ShellRoute => r.view === "home" || r.view === "space";

/** The route with the navigator at `nav`; a view outside the App's shell becomes Home. */
export const withNav = (r: Route, nav: NavPlace): Route => (isShellRoute(r) ? { ...r, nav } : { view: "home", nav });

/** The route for a path with its query; anything unknown is Home. */
export function parse(path: string): Route {
  const { pathname, search } = new URL(path, "http://app");
  const nav = navOf(search);
  const [first, ...rest] = pathname.split("/").filter(Boolean);
  switch (first) {
    case "s": {
      const [space, tab, ...more] = rest;
      if (!space) break;
      const embed = new URLSearchParams(search).get("embed") === "1";
      if (embed) return { view: "space", space: dec(space), embed };
      const at = { view: "space" as const, space: dec(space), ...(nav ? { nav } : {}) };
      if (tab === "files") return { ...at, tab, ...(more.length ? { files: filesOf(more) } : {}) };
      if (tab === "terminals" && more.length === 1) return { ...at, tab, terminal: dec(more[0] ?? "") };
      return tab && !more.length ? { ...at, tab: dec(tab) } : at;
    }
    case "admin":
      return rest[0]
        ? { view: "admin", section: dec(rest[0]), ...(rest[1] ? { item: dec(rest[1]) } : {}) }
        : { view: "admin" };
    case "debug":
      return { view: "debug" };
  }
  return nav ? { view: "home", nav } : { view: "home" };
}

/** The path for a route. */
export function href(r: Route): string {
  switch (r.view) {
    case "home":
      return `/${navQuery(r.nav)}`;
    case "space": {
      const files =
        r.tab === "files" && r.files
          ? filesPath(r.files)
          : r.tab === "terminals" && r.terminal
            ? `/${enc(r.terminal)}`
            : "";
      if (r.embed) return `/s/${enc(r.space)}?embed=1`;
      return `/s/${enc(r.space)}${r.tab ? `/${enc(r.tab)}${files}` : ""}${navQuery(r.nav)}`;
    }
    case "admin":
      return r.section ? `/admin/${enc(r.section)}${r.item ? `/${enc(r.item)}` : ""}` : "/admin";
    case "debug":
      return "/debug";
  }
}

/** Whether this page is an embed (a space's chat alone, in a frame): its links open in the top window. */
export const inEmbed = () =>
  typeof location !== "undefined" &&
  location.pathname.startsWith("/s/") &&
  new URLSearchParams(location.search).get("embed") === "1";

/** The current address, without the hash. */
export const here = () => location.pathname + location.search;

const listeners = new Set<() => void>();
const notify = () => {
  for (const l of listeners) l();
};

/**
 * What the App keeps in each history entry: how many App entries are behind it, so Back can stay
 * inside the App, and whether it's the place the App came back to as it opened.
 */
type EntryState = { depth?: number; restored?: boolean };
const entry = () => (history.state as EntryState | null) ?? {};
const depth = () => entry().depth ?? 0;

/** Whether this history entry is the place the App came back to as it opened. */
export const isRestored = () => entry().restored === true;

/** Opens the App at `path` (before the first render), marked as the place it came back to. */
export function restoreTo(path: string) {
  history.replaceState({ restored: true } satisfies EntryState, "", path);
}

/** A view with unsaved work, at `path`: leaving it asks first. */
let guard: { path: string; ask: (proceed: () => void) => void } | undefined;

/**
 * Holds the App on the current view: `navigate`, Back and Forward call `ask` instead of going, with
 * what goes there after all. Returns the function that lets go, to call before that.
 */
export function guardLeave(ask: (proceed: () => void) => void) {
  const mine = { path: here(), ask };
  guard = mine;
  return () => {
    if (guard === mine) guard = undefined;
  };
}

/**
 * Goes to a route: a new history entry, or with `replace` the current one (for a correction, such as
 * the agent a space picked for you, that Back shouldn't stop at). The hash (Debug's) is dropped.
 */
export function navigate(r: Route, { replace = false } = {}) {
  const path = href(r);
  if (path === here() && !location.hash) return;
  if (guard && path !== guard.path) return guard.ask(() => navigate(r, { replace }));
  if (replace) history.replaceState({ depth: depth() }, "", path);
  else history.pushState({ depth: depth() + 1 }, "", path);
  notify();
}

/** Back to where you came from in the App, or to `fallback` when this page was opened directly. */
export function goBack(fallback: Route) {
  if (depth() > 0) history.back();
  else navigate(fallback, { replace: true });
}

/** The current route, following Back, Forward and `navigate`. */
export function useRoute(): Route {
  const [path, setPath] = useState(here);
  useEffect(() => {
    const on = () => {
      if (guard && here() !== guard.path) {
        // Back or Forward left already: return to the guarded view, and ask. From the entry put
        // back, Back goes where that did.
        history.pushState({ depth: depth() + 1 }, "", guard.path);
        guard.ask(() => history.back());
        return;
      }
      setPath(here());
    };
    listeners.add(on);
    window.addEventListener("popstate", on);
    return () => {
      listeners.delete(on);
      window.removeEventListener("popstate", on);
    };
  }, []);
  return useMemo(() => parse(path), [path]);
}
