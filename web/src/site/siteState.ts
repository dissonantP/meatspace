import { sitePath } from "@meatspace/shared";

const KEY = "meatspace.siteState";

/** Where a space's site was left: its page within the site (path, query, hash) and how far it was scrolled. */
export type SiteState = { folder: string; page: string; scroll: number };

function all(): Record<string, SiteState> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, SiteState>;
  } catch {
    return {};
  }
}

/** Where the space's site was left, if that was in the folder it has now. */
export function loadSiteState(spaceId: string, folder: string): SiteState | undefined {
  const s = all()[spaceId];
  return s?.folder === folder && typeof s.page === "string" ? s : undefined;
}

export function saveSiteState(spaceId: string, state: SiteState) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...all(), [spaceId]: state }));
  } catch {
    // Storage unavailable: it just isn't remembered.
  }
}

/** The page to open a site on, and how far down: a link's page (from its top or `#anchor`) over where it was left. */
export function startOf(saved: SiteState | undefined, linked: string | undefined): { page: string; scroll?: number } {
  if (linked !== undefined) return { page: linked };
  return saved?.page ? { page: saved.page, scroll: saved.scroll } : { page: "" };
}

/** The site's own page the window is on (relative to the site's root), or undefined if it left the site. */
export function pageOf(spaceId: string, win: Window): string | undefined {
  const root = sitePath(spaceId);
  const { pathname, search, hash } = win.location;
  return pathname.startsWith(root) ? pathname.slice(root.length) + search + hash : undefined;
}
