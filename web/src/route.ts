import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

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
      /** The workflow open in the Workflows tab's editor, after `tasks` in the URL. */
      workflow?: string;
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
      if (tab === "tasks" && more.length === 1) return { ...at, tab, workflow: dec(more[0] ?? "") };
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

/** What the open tab has open, as the path after it. */
function withinTab(r: Extract<Route, { view: "space" }>) {
  if (r.tab === "files") return r.files ? filesPath(r.files) : "";
  const item = r.tab === "terminals" ? r.terminal : r.tab === "tasks" ? r.workflow : undefined;
  return item ? `/${enc(item)}` : "";
}

/** The path for a route. */
export function href(r: Route): string {
  switch (r.view) {
    case "home":
      return `/${navQuery(r.nav)}`;
    case "space": {
      if (r.embed) return `/s/${enc(r.space)}?embed=1`;
      return `/s/${enc(r.space)}${r.tab ? `/${enc(r.tab)}${withinTab(r)}` : ""}${navQuery(r.nav)}`;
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
type EntryState = { depth?: number; restored?: boolean; from?: string; step?: string };
const entry = () => (history.state as EntryState | null) ?? {};
const depth = () => entry().depth ?? 0;

/** Whether this history entry is the place the App came back to as it opened. */
export const isRestored = () => entry().restored === true;

/** Opens the App at `path` (before the first render), marked as the place it came back to. */
export function restoreTo(path: string) {
  history.replaceState({ restored: true } satisfies EntryState, "", path);
}

/** A view with unsaved work: whether a route keeps it, and how to ask before one that doesn't. */
type Guard = { keeps: (to: Route) => boolean; ask: (proceed: () => void) => void };
const guards = new Set<Guard>();
const blocking = (to: Route) => [...guards].find((g) => !g.keeps(to));
/** The address on screen: where Back or Forward is put back to when a guard holds. */
let shown = "";

/**
 * Guards unsaved work: `navigate`, Back and Forward call `ask` instead of going anywhere `keeps`
 * says no to (by default anywhere but here), with what goes there after all. Returns the function
 * that lets go, to call before that.
 */
export function guardLeave(ask: Guard["ask"], keeps?: Guard["keeps"]) {
  const held = here();
  const guard = { ask, keeps: keeps ?? ((to: Route) => href(to) === held) };
  guards.add(guard);
  return () => void guards.delete(guard);
}

/**
 * Goes to a route: a new history entry, or with `replace` the current one (for a correction, such as
 * the agent a space picked for you, that Back shouldn't stop at). The hash (Debug's) is dropped.
 * `onArrive` runs once there, which a guard can put off or cancel.
 */
export function navigate(r: Route, options: { replace?: boolean; onArrive?: () => void } = {}) {
  const path = href(r);
  if (path === here() && !location.hash) return options.onArrive?.();
  const guard = blocking(r);
  if (guard) return guard.ask(() => navigate(r, options));
  // A step (see useBackStep) stays through other tabs, for the pane that keeps showing it; going to the Workflows
  // tab's own list closes it.
  const toList = r.view === "space" && r.tab === "tasks" && !r.workflow;
  const step = toList && new URL(path, location.origin).pathname !== location.pathname ? undefined : entry().step;
  if (options.replace) history.replaceState({ depth: depth(), from: entry().from, step }, "", path);
  else history.pushState({ depth: depth() + 1, from: here(), step } satisfies EntryState, "", path);
  shown = here();
  notify();
  options.onArrive?.();
}

const subscribe = (on: () => void) => {
  listeners.add(on);
  window.addEventListener("popstate", on);
  return () => {
    listeners.delete(on);
    window.removeEventListener("popstate", on);
  };
};

/**
 * A view within a page that Back closes, without an address of its own: `enter` adds a history
 * entry that says it's open (so it stays open through a reload), and `leave` goes Back from it.
 */
export function useBackStep(step: string) {
  const open = useSyncExternalStore(subscribe, () => entry().step === step);
  const enter = () => {
    history.pushState({ depth: depth() + 1, from: here(), step } satisfies EntryState, "", here());
    notify();
  };
  return { open, enter, leave: () => history.back() };
}

/** Back to where you came from in the App, or to `fallback` when this page was opened directly. */
export function goBack(fallback: Route) {
  if (depth() > 0) history.back();
  else navigate(fallback, { replace: true });
}

/** To `to`: by Back if that's where you came here from, else as a new step. */
export function backTo(to: Route) {
  if (entry().from === href(to)) history.back();
  else navigate(to);
}

/** The current route, following Back, Forward and `navigate`. */
export function useRoute(): Route {
  const [path, setPath] = useState(here);
  useEffect(() => {
    shown = here();
    const on = () => {
      const guard = here() === shown ? undefined : blocking(parse(here()));
      if (guard) {
        // Back or Forward left already: return to the guarded view, and ask. From the entry put
        // back, Back goes where that did.
        history.pushState({ depth: depth() + 1, from: here() } satisfies EntryState, "", shown);
        guard.ask(() => history.back());
        return;
      }
      shown = here();
      setPath(shown);
    };
    return subscribe(on);
  }, []);
  return useMemo(() => parse(path), [path]);
}
