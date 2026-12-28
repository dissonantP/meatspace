import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// One process at a time per `name` in `folder`. The lock is SQLite's, which the system drops however its holder ends, so
// unlike a pid in a file it's never left over; the pid beside it is only believed while the lock is held.

const lockFile = (folder: string, name: string) => join(folder, `${name}.lock`);
const pidFile = (folder: string, name: string) => join(folder, `${name}.pid`);

/** Kept while they're held: one that's collected lets go. */
const held = new Set<DatabaseSync>();

/** Waits `timeout` ms for one that only looks whether it's held. */
function lock(folder: string, name: string, timeout = 0): DatabaseSync | undefined {
  const db = new DatabaseSync(lockFile(folder, name), { timeout });
  try {
    db.exec("BEGIN EXCLUSIVE");
    return db;
  } catch (e) {
    db.close();
    // SQLITE_BUSY: another has it.
    if ((e as { errcode?: number }).errcode === 5) return undefined;
    throw e;
  }
}

/** Takes it until the returned function is called or this process ends; undefined if another has it. */
export function takeLock(folder: string, name: string): (() => void) | undefined {
  const db = lock(folder, name, 500);
  if (!db) return undefined;
  held.add(db);
  writeFileSync(pidFile(folder, name), `${process.pid}`, { mode: 0o600 });
  return () => {
    if (held.delete(db)) db.close();
  };
}

/** The process that has it; undefined if none does. */
export function lockedBy(folder: string, name: string): number | undefined {
  let db: DatabaseSync | undefined;
  try {
    db = lock(folder, name);
  } catch {
    // The folder isn't there.
    return undefined;
  }
  if (db) {
    db.close();
    return undefined;
  }
  try {
    return Number(readFileSync(pidFile(folder, name), "utf8"));
  } catch {
    // Taken just now, and not said by whom yet.
    return undefined;
  }
}
