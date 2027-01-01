import { HOME_SPACE_ID, type LinkInfo, linkedId } from "@meatspace/shared";
import type { Space } from "../spaces/spaces";

/** A space of a linked Meatspace, as a search finds it. */
export type LinkedFound = LinkInfo["spaces"][number] & { link: LinkInfo };

/** A space whose name matches the search, with the path to it and where in its name the match is. */
export type Match = { key: string; name: string; path: string; at: number } & (
  | { space: Space; linked?: undefined }
  | { linked: LinkedFound; space?: undefined }
);

/** The names above `s`, outermost first, stopping at the root and at a space that comes round again. */
function namesAbove<S extends { id: string; name: string }>(
  s: S,
  byId: ReadonlyMap<string, S>,
  parentOf: (s: S) => string | undefined,
) {
  const up: string[] = [];
  const seen = new Set([s.id]);
  for (let p = byId.get(parentOf(s) ?? ""); p && parentOf(p) && !seen.has(p.id); p = byId.get(parentOf(p) ?? "")) {
    seen.add(p.id);
    up.unshift(p.name);
  }
  return up;
}

/** This Meatspace's spaces: the path is the ancestors below Home, or "Home" for a top-level space; Home has none. */
function own(all: readonly Space[]) {
  const byId = new Map(all.map((s) => [s.id, s]));
  return all.map((space) => ({
    key: space.id,
    name: space.name,
    space,
    path: () =>
      namesAbove(space, byId, (s) => s.parent).join(" / ") ||
      (space.parent ? (byId.get(HOME_SPACE_ID)?.name ?? "") : ""),
  }));
}

/**
 * The linked Meatspaces' spaces, each path led by its link's name. One Meatspace behind two links has each of its
 * spaces once, over the link that can do the most with it.
 */
function theirs(links: readonly LinkInfo[]) {
  const does = (l: LinkInfo) => [l.reachable, l.operate, l.writes].map(Number).join("");
  const best = [...links].sort((a, b) => does(b).localeCompare(does(a)));
  const seen = new Set<string>();
  return best.flatMap((link) => {
    const byId = new Map(link.spaces.map((s) => [s.id, s]));
    return link.spaces.flatMap((space) => {
      const there = `${link.peer ?? link.id}~${space.id}`;
      if (seen.has(there)) return [];
      seen.add(there);
      return [
        {
          key: linkedId(link.id, space.id),
          name: space.name,
          linked: { ...space, link },
          path: () => [link.name, ...namesAbove(space, byId, (s) => s.parentId)].join(" / "),
        },
      ];
    });
  });
}

/**
 * Every space whose name contains `query`, ignoring case, earliest match first and then by name: this Meatspace's,
 * and those the sidebar shows of the `links`.
 */
export function matchSpaces(all: readonly Space[], query: string, links: readonly LinkInfo[] = []): Match[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return [...own(all), ...theirs(links)]
    .map((found) => ({ found, at: found.name.toLowerCase().indexOf(q) }))
    .filter((m) => m.at >= 0)
    .sort((a, b) => a.at - b.at || a.found.name.localeCompare(b.found.name))
    .map(({ found, at }) => ({ ...found, at, path: found.path() }) as Match);
}
