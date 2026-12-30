import { imageType } from "@meatspace/shared";
import { linkedParts } from "../linked/address";

/** What a path from the space's folder starts with when the file is one attached to a message, kept outside the folder. */
export const ATTACHED = "~attachments/";

/**
 * The path from the space's folder of the image `raw` names (relative to the folder, `./`, or absolute inside
 * it); `ATTACHED` and a name for one of the space's attached files (absolute, in its attachments folder);
 * undefined for anything else: not an image, a link to another site, or outside the folder.
 */
export function imagePathIn(folder: string | undefined, raw: string, space?: string): string | undefined {
  const path = raw.trim();
  if (!path || !imageType(path) || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) return undefined;
  const [, id, name] = path.match(/\/attachments\/([^/]+)\/([^/]+)$/) ?? [];
  // A linked space's files are under the id it has on its own Meatspace.
  if (space && id === (linkedParts(space)?.space ?? space)) return ATTACHED + name;
  return inFolder(folder, path);
}

/** `path` made relative to the space's folder (it may be absolute inside it, or start with `./`); undefined if it isn't in it or climbs out. */
function inFolder(folder: string | undefined, path: string): string | undefined {
  if (path.startsWith("/")) {
    const root = folder?.replace(/\/+$/, "");
    if (!root || !path.startsWith(`${root}/`)) return undefined;
    path = path.slice(root.length + 1);
  }
  path = path.replace(/^(\.\/)+/, "");
  return path.split("/").some((p) => !p || p === "." || p === "..") ? undefined : path;
}

/**
 * The path from the space's folder of the file `raw` names (see `imagePathIn`, but any file), without a
 * trailing line number (`x.ts:42`, `x.ts:42:7`) or `#L42`, which the Files tab can't scroll to.
 */
export function filePathIn(folder: string | undefined, raw: string): string | undefined {
  const path = raw.trim().replace(/(?::\d+){1,2}$|#L\d+.*$/, "");
  if (!path || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) return undefined;
  return inFolder(folder, path);
}

/** Paths (images or any file) in running text, with an optional line number: an extension, no spaces, not part of a longer word or address. Only the ones that exist or are images get linked. */
export const FILE_PATH = /(?<![\w/.:@~-])(?:\/|\.\/)?[\w.@+-]+(?:\/[\w.@+-]+)*\.[a-z]\w{0,9}(?::\d+){0,2}(?![\w/-])/gi;
