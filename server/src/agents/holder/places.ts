import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What a holder that's a process of its own has in its folder, which only its account may open. */
export const SOCKET = "agents.sock";
/** What a server needs to attach, made anew each time the holder starts. */
export const SECRET = "attach-secret";
/** The folder of the version that runs, for whoever removes old ones. */
const RUNS_FROM = "runs-from";
/** Made by install.sh once a newer version of the holder is installed, which takes over at a quiet moment (../holder-update.ts). */
export const UPDATE_WAITS = "update-waits";

export const saysVersion = (folder: string, version: string) =>
  writeFileSync(join(folder, RUNS_FROM), version, { mode: 0o600 });

/** The folder of the version that runs, or ran last; undefined if none has. */
export function runningVersion(folder: string): string | undefined {
  try {
    return readFileSync(join(folder, RUNS_FROM), "utf8");
  } catch {
    return undefined;
  }
}
