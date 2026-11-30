import { imageType } from "@meatspace/shared";

/**
 * The path from the space's folder of the image `raw` names (relative to the folder, `./`, or absolute inside
 * it); undefined for anything else: not an image, a link to another site, or outside the folder.
 */
export function imagePathIn(folder: string | undefined, raw: string): string | undefined {
  let path = raw.trim();
  if (!path || !imageType(path) || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) return undefined;
  if (path.startsWith("/")) {
    const root = folder?.replace(/\/+$/, "");
    if (!root || !path.startsWith(`${root}/`)) return undefined;
    path = path.slice(root.length + 1);
  }
  path = path.replace(/^(\.\/)+/, "");
  return path.split("/").some((p) => !p || p === "." || p === "..") ? undefined : path;
}

/** Image paths in running text: no spaces, an image extension, not part of a longer word or address. */
export const IMAGE_PATH =
  /(?<![\w/.:@~-])(?:\/|\.\/)?[\w.@+-]+(?:\/[\w.@+-]+)*\.(?:png|jpe?g|gif|webp|avif|svg)(?![\w/-])/gi;
