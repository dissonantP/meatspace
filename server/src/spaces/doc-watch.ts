import { type FSWatcher, readdirSync, statSync, watch } from "node:fs";
import { join } from "node:path";

/** Folders never watched: hidden ones (`.git`) and installed packages, which hold no docs and a lot of folders. */
const SKIPPED = /^(\.|node_modules$)/;

/** A watch on more folders than this is given up on, so one big tree can't use up the system's watches. */
export const MAX_WATCHED_DIRS = 500;

export type DocWatch = { close(): void };

/**
 * Watches a folder and the folders in it, but not hidden ones or `node_modules`, calling `onChange` when
 * anything in them changes. Never throws and never lets a watcher's error go unhandled: if a watch can't be
 * made (no watches left, a folder gone, too many folders), everything is closed and `onFail` is called once,
 * for the caller to fall back to reading the docs again now and then. Not recursive: Node's recursive watch
 * on Linux makes watches for new folders itself, where an ENOSPC can't be caught.
 */
export function watchDocs(
  root: string,
  onChange: (file?: string) => void,
  onFail: (e: unknown) => void,
): DocWatch | undefined {
  const watchers = new Map<string, FSWatcher>();
  let failed = false;
  const close = () => {
    for (const w of watchers.values()) {
      try {
        w.close();
      } catch {}
    }
    watchers.clear();
  };
  const fail = (e: unknown) => {
    if (failed) return;
    failed = true;
    close();
    onFail(e);
  };
  const add = (dir: string) => {
    if (failed || watchers.has(dir)) return;
    if (watchers.size >= MAX_WATCHED_DIRS) return fail(new Error(`more than ${MAX_WATCHED_DIRS} folders`));
    let w: FSWatcher;
    try {
      w = watch(dir, (kind, name) => {
        try {
          onChange(name?.toString());
          if (kind === "rename" && name) addTree(join(dir, name.toString()));
        } catch (e) {
          fail(e);
        }
      });
    } catch (e) {
      return fail(e);
    }
    w.unref();
    w.on("error", (e) => {
      // A folder that went away is not a failure of the rest.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        watchers.delete(dir);
        w.close();
        onChange();
      } else fail(e);
    });
    watchers.set(dir, w);
  };
  const addTree = (dir: string) => {
    let entries: import("node:fs").Dirent[];
    try {
      if (!statSync(dir).isDirectory()) return;
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // gone again, or unreadable: its docs are not listed either
    }
    add(dir);
    for (const e of entries) if (e.isDirectory() && !SKIPPED.test(e.name)) addTree(join(dir, e.name));
  };
  addTree(root);
  return failed ? undefined : { close };
}
