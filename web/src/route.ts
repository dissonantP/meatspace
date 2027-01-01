import { Day, SpaceId, sitePath } from "@meatspace/shared";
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
const navQuery = (nav?: NavPlace, at?: string) => {
  const query = new URLSearchParams({ ...(at ? { at } : {}), ...nav }).toString();
  return query && `?${query}`;
};
/** The query and `#anchor` of the Site page a route asks for. */
const pageAt = (r: { tab?: string; page?: string }) =>
  r.tab === "site" ? r.page?.slice(r.page.split(/[?#]/, 1)[0]?.length) : undefined;

/**
 * Where you are, as the URL says it: Home, a space on one of its tabs, the tracker, the daily goals, Admin, or Debug. Admin with no section shows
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
      /**
       * The Site page a link asked for: its path within the site as a URL has it, with its query and
       * `#anchor` (see `sitePageOf`). After `site` in the URL, the query and anchor in `?at=`.
       */
      page?: string;
      /** The workflow open in the Workflows tab's editor, after `tasks` in the URL. */
      workflow?: string;
      nav?: NavPlace;
      /** `?embed=1`: just the space's chat, for a frame (see Embed). */
      embed?: true;
    }
  /** The tracker: of all spaces, or of one. */
  | { view: "tracker"; space?: string; nav?: NavPlace }
  /** A space of a linked Meatspace, over the link it's on. */
  /** `tasks`: opened for its tasks, not its chat. */
  | { view: "linked"; link: string; space: string; tasks?: true; nav?: NavPlace }
  /** The daily goals: today, or another day. */
  | { view: "daily"; day?: Day; nav?: NavPlace }
  /** Admin, on one of its sections (an id `admin/sections` knows). */
  /** `part`: one thing within the item's own page, such as a hook on a machine's. */
  | { view: "admin"; section?: string; item?: string; part?: string }
  | { view: "debug" };

/** Admin pages that went into others: an old link or bookmark lands where their settings are now. */
const MOVED_PAGES: Record<string, string> = {
  app: "appearance",
  account: "general",
  "spaces-folder": "general",
  "allowed-folders": "general",
  sharing: "overview",
};
export const movedPage = (id: string) => (Object.hasOwn(MOVED_PAGES, id) ? (MOVED_PAGES[id] as string) : id);

const enc = encodeURIComponent;
const dec = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * `page`, a link's path, query and `#anchor` under a space's Site, resolved as the browser would: a
 * folder's becomes its index.html. Undefined if it would lead out of the site, or to one of its handlers or
 * commands: opening an address mustn't run anything.
 */
export function sitePageOf(spaceId: string, page: string): string | undefined {
  const root = sitePath(spaceId);
  const { pathname, search, hash } = new URL(root + page, "http://app");
  // An encoded slash or backslash is one to the server, which would resolve `..` around it.
  if (!pathname.startsWith(root) || /%(2f|5c)/i.test(pathname)) return;
  const path = pathname.slice(root.length);
  // Decoded as the server decodes it.
  const asked = dec(path);
  if (/^(handlers|commands)(\/|$)/.test(asked)) return;
  return `${path === "" || path.endsWith("/") ? `${path}index.html` : path}${search}${hash}`;
}

/**
 * Where a link to a Site page (`/site/<spaceId>/<page>`, or that in full on the App's own address)
 * goes in the App: the space's Site tab, on that page. Undefined for any other link.
 */
export function siteRoute(link: string, origin = globalThis.location?.origin ?? "http://app"): Route | undefined {
  if (!link.startsWith("/") && !link.startsWith(`${origin}/`)) return;
  if (!URL.canParse(link, origin)) return;
  const url = new URL(link, origin);
  const [, space, rest = ""] = /^\/site\/([^/]+)(?:\/(.*))?$/.exec(url.pathname) ?? [];
  if (url.origin !== origin || !space || !SpaceId.safeParse(space).success) return;
  const page = sitePageOf(space, rest + url.search + url.hash);
  return page === undefined ? undefined : { view: "space", space, tab: "site", page };
}

/** A view of the App's own shell, which the navigator sits beside. */
export type ShellRoute = Extract<Route, { view: "home" | "space" | "tracker" | "daily" | "linked" }>;
export const isShellRoute = (r: Route): r is ShellRoute =>
  r.view === "home" || r.view === "space" || r.view === "tracker" || r.view === "daily" || r.view === "linked";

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
      const base = { view: "space" as const, space: dec(space), ...(nav ? { nav } : {}) };
      if (tab === "files") return { ...base, tab, ...(more.length ? { files: filesOf(more) } : {}) };
      if (tab === "site" && more.length) {
        const at = new URLSearchParams(search).get("at") ?? "";
        const page = more.join("/") + (/^[?#]/.test(at) ? at : "");
        return { ...base, tab, page };
      }
      if (tab === "terminals" && more.length === 1) return { ...base, tab, terminal: dec(more[0] ?? "") };
      if (tab === "tasks" && more.length === 1) return { ...base, tab, workflow: dec(more[0] ?? "") };
      return tab && !more.length ? { ...base, tab: dec(tab) } : base;
    }
    case "linked": {
      const [link, space, tab] = rest;
      if (!link || !space) break;
      const to = { view: "linked" as const, link: dec(link), space: dec(space), ...(nav && { nav }) };
      // Only its tasks have an address of their own, for what leads to them.
      return tab === "tracker" ? { ...to, tasks: true } : to;
    }
    case "tracker":
      return { view: "tracker", ...(rest[0] && { space: dec(rest[0]) }), ...(nav && { nav }) };
    case "daily": {
      const day = Day.safeParse(rest[0]).data;
      return { view: "daily", ...(day && { day }), ...(nav && { nav }) };
    }
    case "admin":
      return rest[0]
        ? {
            view: "admin",
            section: movedPage(dec(rest[0])),
            ...(rest[1] ? { item: dec(rest[1]) } : {}),
            ...(rest[1] && rest[2] ? { part: dec(rest[2]) } : {}),
          }
        : { view: "admin" };
    case "debug":
      return { view: "debug" };
  }
  return nav ? { view: "home", nav } : { view: "home" };
}

/** What the open tab has open, as the path after it. */
function withinTab(r: Extract<Route, { view: "space" }>) {
  if (r.tab === "files") return r.files ? filesPath(r.files) : "";
  if (r.tab === "site") return r.page ? `/${r.page.split(/[?#]/, 1)[0]}` : "";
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
      return `/s/${enc(r.space)}${r.tab ? `/${enc(r.tab)}${withinTab(r)}` : ""}${navQuery(r.nav, pageAt(r))}`;
    }
    case "linked":
      return `/linked/${enc(r.link)}/${enc(r.space)}${r.tasks ? "/tracker" : ""}${navQuery(r.nav)}`;
    case "tracker":
      return `/tracker${r.space ? `/${enc(r.space)}` : ""}${navQuery(r.nav)}`;
    case "daily":
      return `/daily${r.day ? `/${r.day}` : ""}${navQuery(r.nav)}`;
    case "admin":
      return r.section
        ? `/admin/${[r.section, r.item, r.item && r.part].flatMap((p) => (p ? [enc(p)] : [])).join("/")}`
        : "/admin";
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

/** `to` with the navigator left where it is now (its mode), unless it names a place for it. */
export function keepingNav(to: Route): Route {
  const now = parse(here());
  const nav = isShellRoute(now) ? now.nav : undefined;
  return nav && isShellRoute(to) && !to.nav ? { ...to, nav } : to;
}

/**
 * Where a link to a space (`/s/<spaceId>`), one of a linked Meatspace (`/linked/<link>/<spaceId>`), the tracker
 * (`/tracker`, `/tracker/<spaceId>`), the daily goals (`/daily`, `/daily/<day>`) or Admin (`/admin`, `/admin/<page>`)
 * goes in the App. Undefined for any other.
 */
export const appRoute = (link: string): Route | undefined =>
  /^\/(s\/|linked\/[^/?#]+\/[^/?#]|(tracker|daily|admin)(?=[/?#]|$))/.test(link) ? parse(link) : undefined;

/** A click that isn't asking the browser for a new tab or window. */
export const isPlainClick = (e: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** Opens an address found in plain text: a Site page in the App, anything else in a new tab. */
export function openAddress(url: string) {
  const site = siteRoute(url);
  if (site) navigate(keepingNav(site));
  else openOutside(url);
}

/** Opens `url` in a tab of its own, never as a place in this App. */
export function openOutside(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

/**
 * Before leaving a space's address that names no tab (it shows the chat) for another of its tabs, names
 * the chat in it: Back would otherwise go to the tab it was last on, the one being left.
 */
function nameChatTab(to: Route) {
  const now = parse(here());
  if (now.view !== "space" || now.tab || to.view !== "space" || to.space !== now.space) return;
  if (to.tab && to.tab !== "chat") history.replaceState(history.state, "", href({ ...now, tab: "chat" }));
}

/**
 * Goes to a route: a new history entry, or with `replace` the current one (for a correction, such as
 * the agent a space picked for you, that Back shouldn't stop at). The hash (Debug's) is dropped.
 */
export function navigate(r: Route, options: { replace?: boolean } = {}) {
  const path = href(r);
  if (path === here() && !location.hash) return;
  const guard = blocking(r);
  if (guard) return guard.ask(() => navigate(r, options));
  // A step (see useBackStep) stays through other tabs, for the pane that keeps showing it; going to the Workflows
  // tab's own list, or the Tasks tab, closes it.
  const toList = r.view === "space" && (r.tab === "tracker" || (r.tab === "tasks" && !r.workflow));
  const elsewhere = new URL(path, location.origin).pathname !== location.pathname;
  const step = elsewhere && toList ? undefined : entry().step;
  if (!options.replace) nameChatTab(r);
  if (options.replace) history.replaceState({ depth: depth(), from: entry().from, step }, "", path);
  else history.pushState({ depth: depth() + 1, from: here(), step } satisfies EntryState, "", path);
  shown = here();
  notify();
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

/** The address in the App you came here from, if you did. */
export const cameFrom = () => entry().from;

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
