import { HOME_SPACE_ID } from "@meatspace/shared";
import type { Space } from "../spaces/spaces";

/** A space whose name matches the search, with the path to it and where in its name the match is. */
export type Match = { space: Space; path: string; at: number };

/**
 * Every space whose name contains `query`, ignoring case, earliest match first and then by name. A space's path is
 * its ancestors below Home, or "Home" for a top-level space; Home itself has none.
 */
export function matchSpaces(all: readonly Space[], query: string): Match[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const byId = new Map(all.map((s) => [s.id, s]));
  const pathOf = (s: Space) => {
    const up: string[] = [];
    for (let p = byId.get(s.parent ?? ""); p && p.id !== HOME_SPACE_ID; p = byId.get(p.parent ?? ""))
      up.unshift(p.name);
    // A space at the root, or under one, isn't in Home.
    return up.join(" / ") || (s.parent === HOME_SPACE_ID ? "Home" : "");
  };
  return all
    .map((space) => ({ space, at: space.name.toLowerCase().indexOf(q) }))
    .filter((m) => m.at >= 0)
    .sort((a, b) => a.at - b.at || a.space.name.localeCompare(b.space.name))
    .map((m) => ({ ...m, path: pathOf(m.space) }));
}
