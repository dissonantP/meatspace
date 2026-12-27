import { mkdirSync, rmdirSync, statSync } from "node:fs";
import { AccountError } from "./files";

/** As Claude Code's: one not touched for this long was left behind. */
const STALE_MS = 10_000;
const RETRY_MS = 100;

/**
 * `run` while holding Claude Code's own locks (a folder each, made to take it and removed after), so it
 * neither refreshes a token nor writes its files under it.
 */
export async function withLocks<T>(locks: readonly string[], run: () => T, waitMs = 15_000): Promise<T> {
  const until = Date.now() + waitMs;
  for (;;) {
    const held: string[] = [];
    try {
      for (const lock of locks) {
        take(lock);
        held.push(lock);
      }
      // `run` is synchronous, so the locks are never held long enough to look stale.
      return run();
    } catch (e) {
      if (!(e instanceof Busy)) throw e;
      if (Date.now() > until) throw new AccountError("Claude Code is busy with its login: try again in a moment");
    } finally {
      for (const lock of held.reverse()) rmdirSync(lock);
    }
    // All given back before waiting, so two that want them can't each hold what the other needs.
    await new Promise((done) => setTimeout(done, RETRY_MS));
  }
}

class Busy extends Error {}

function take(lock: string) {
  try {
    mkdirSync(lock);
    return;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const stat = statSync(lock, { throwIfNoEntry: false });
  if (stat && Date.now() - stat.mtimeMs > STALE_MS) rmdirSync(lock);
  throw new Busy();
}
