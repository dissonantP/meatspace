import { FileEntry, FolderListing } from "@meatspace/shared";
import { useCallback, useState } from "react";
import { api, errorText } from "../api";

/** A folder's listing as it loads: undefined while it loads, then its subfolders or why it failed. */
export type Loaded = { listing: FolderListing } | { error: string } | undefined;

/** Lists a folder's subfolders by full path, or the roots without one; see FolderListing. */
export type FolderSource = (path?: string) => Promise<FolderListing>;

/** The folders on `host`, from its roots (the folders agents may work in) down. */
export const hostFolders =
  (host: string): FolderSource =>
  async (path) => {
    const query = path === undefined ? "" : `?${new URLSearchParams({ path })}`;
    return FolderListing.parse(
      await (await api(`/api/agents/hosts/${encodeURIComponent(host)}/folders${query}`)).json(),
    );
  };

/** The folders from the user's home folder down, wherever they are: where an allowed folder is picked. */
export const homeFolders: FolderSource = async (path) => {
  const query = path === undefined ? "" : `?${new URLSearchParams({ path })}`;
  return FolderListing.parse(await (await api(`/api/settings/allowed-folders/browse${query}`)).json());
};

/**
 * The folders in a space's folder (`root`, its full path), its one root, through the space's
 * Files listing; hidden ones are left out, as on a host.
 */
export const spaceFolders =
  (space: string, root: string): FolderSource =>
  async (path) => {
    if (path === undefined) return { folders: [root] };
    const dir = path.slice(root.length + 1);
    const entries = FileEntry.array().parse(
      await (await api(`/api/spaces/${encodeURIComponent(space)}/files?${new URLSearchParams({ dir })}`)).json(),
    );
    return {
      root,
      path,
      folders: entries.filter((e) => e.folder && !e.name.startsWith(".")).map((e) => `${path}/${e.name}`),
    };
  };

/** The roots (key "") and folder listings loaded so far, by path, and the root each folder is in. */
export function useFolders(source: FolderSource) {
  const [byPath, setByPath] = useState<Record<string, Loaded>>({});
  const [roots, setRoots] = useState<Record<string, string>>({});

  /** Loads (or reloads) `path`'s subfolders, or the roots without one; resolves to the listing, if it loaded. */
  const load = useCallback(
    async (path?: string) => {
      const key = path ?? "";
      setByPath((m) => ({ ...m, [key]: undefined }));
      try {
        const listing = await source(path);
        setByPath((m) => ({ ...m, [key]: { listing } }));
        // A root is its own root; every other folder is in its listing's root.
        setRoots((r) => ({
          ...r,
          ...Object.fromEntries(listing.folders.map((f) => [f, listing.root ?? f])),
        }));
        return listing;
      } catch (e) {
        setByPath((m) => ({ ...m, [key]: { error: errorText(e) } }));
      }
    },
    [source],
  );

  return {
    get: (path?: string) => byPath[path ?? ""],
    has: (path: string) => path in byPath,
    rootOf: (path: string) => roots[path],
    load,
  };
}
