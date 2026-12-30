import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { FolderListing } from "@meatspace/shared";
import { FolderError } from "../agents/registry";
import { isPrivatePath } from "../claude-accounts/paths";
import { editSettings, loadSettings } from "../settings";

/**
 * Admin › General's allowed folders: extra folders agents on this machine may work in, in settings.json's
 * `allowedFolders`. The projects folder and the spaces roots stay allowed without being listed.
 */
export class AllowedFolders {
  constructor(
    private readonly configDir: string,
    /** Called with `get()` after the list changes. */
    private readonly onChange: () => void,
    /** Lists the subfolders of a path at or under the roots given; the folder picker's source. */
    private readonly list: (roots: string[], path?: string) => Promise<FolderListing>,
  ) {}

  /**
   * The folder picker's listing: from the home folder down, wherever it is, since adding a folder
   * is what widens the allowed ones. Only the user may ask (see the route).
   */
  browse(path?: string): Promise<FolderListing> {
    return this.list([homedir()], path === undefined ? undefined : expandHome(path));
  }

  get(): string[] {
    return loadSettings(this.configDir).allowedFolders;
  }

  /** Replaces the list; each must be an existing absolute folder (else FolderError). */
  set(folders: string[]): string[] {
    const real = [...new Set(folders.map((f) => existingFolder(expandHome(f))))];
    editSettings(this.configDir, (raw) => {
      raw.allowedFolders = real;
    });
    this.onChange();
    return this.get();
  }
}

/** `~` and `~/x` as the home folder's; relative paths are refused by existingFolder's message. */
export const expandHome = (path: string): string =>
  path === "~" || path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : path;

const existingFolder = (path: string): string => {
  if (!path.startsWith("/")) throw new FolderError(`${path} is not an absolute path (start it with / or ~)`);
  try {
    const real = realpathSync(path);
    if (statSync(real).isDirectory() && !isPrivatePath(real)) return real;
  } catch {}
  throw new FolderError(`${path} is not an existing folder`);
};
