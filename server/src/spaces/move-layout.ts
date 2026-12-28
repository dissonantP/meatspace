import { dirname, join, normalize, relative } from "node:path";
import { type FolderLook, isIn, type Look } from "./move-source";

// Folders of spaces that are one inside another are one set of files: a move copies the outer one, once. All of this
// goes by where folders really are, on the machine that has them.

/** Whether the two folders have files in common: one is the other, or inside it. */
export const overlap = (a: string, b: string) => isIn(a, b) || isIn(b, a);

/** Where a folder is in what's copied: the folder `outer` that's copied, and the way from there to it ("" for that). */
export type Place = { outer: string; sub: string };

/** Where each folder is in what's copied, by the folder; `realOf` says where one really is. */
export function layout(folders: readonly string[], realOf: (folder: string) => string): Map<string, Place> {
  // A name with `..` in it mustn't pass for one inside another, and give a way that leads out of the copy.
  const at = (folder: string) => normalize(realOf(folder));
  // Shortest first, so an outer folder is seen before what's in it.
  const byDepth = [...new Set(folders)].sort((a, b) => at(a).length - at(b).length);
  const places = new Map<string, Place>();
  const outers: string[] = [];
  for (const folder of byDepth) {
    const outer = outers.find((o) => isIn(at(folder), at(o)));
    if (outer === undefined) outers.push(folder);
    places.set(folder, {
      outer: outer ?? folder,
      sub: outer === undefined ? "" : relative(at(outer), at(folder)),
    });
  }
  return places;
}

/** Of the paths below a folder, those below its folder `sub`, as seen from there. */
export const under = (paths: readonly string[], sub: string) =>
  paths.flatMap((path) => (path.startsWith(join(sub, "/")) ? path.slice(join(sub, "/").length) : []));

/**
 * Whether a folder inside another that's copied needs more than that copy: it's a worktree of a repo there, so it gets a
 * repo of its own, as the copy leaves it with none.
 */
export const ownRepo = (outer: FolderLook, sub: string, inner: FolderLook) =>
  inner.shared && outer.gitFiles.includes(join(sub, ".git"));

/** The worktrees in a folder that's copied whole that arrive there without a repo: those that are no space's folder. */
export function worktreesLost(found: Look, folder: string, places: ReadonlyMap<string, Place>): string[] {
  const outer = found.folders[folder];
  if (!outer || "error" in outer) return [];
  const kept = [...places].flatMap(([inner, place]) => {
    const look = found.folders[inner];
    const has = place.outer === folder && place.sub && look && !("error" in look) && ownRepo(outer, place.sub, look);
    return has ? place.sub : [];
  });
  return outer.gitFiles.map((path) => dirname(path)).filter((path) => !kept.includes(path));
}
