import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeJsonFile } from "../json-file";

const HeldSince = z.object({ since: z.iso.datetime(), released: z.literal(true).optional() });

/**
 * `onHold`: nothing starts by itself until the next start without the file. `heldSince`: when the last hold, over now,
 * began. `releasing`: this is the first start after it.
 */
export type StartHold = { onHold: boolean; heldSince?: string; releasing?: true };

/**
 * Whether Meatspace starts on hold: with a file `on-hold` in its config folder. Read once, at the start: to release it,
 * the file is deleted and the server restarted. If it can't be told whether the file is there, this throws, so the
 * server doesn't start. When the hold began stays in the data folder after it: what's from before it can wait for long,
 * through more restarts.
 */
export function startHold(configDir: string, dataDir: string): StartHold {
  const file = sinceFile(dataDir);
  const last = existsSync(file) ? HeldSince.parse(JSON.parse(readFileSync(file, "utf8"))) : undefined;
  if (!lstatSync(join(configDir, "on-hold"), { throwIfNoEntry: false }))
    return {
      onHold: false,
      ...(last && { heldSince: last.since }),
      ...(last && !last.released && { releasing: true }),
    };
  if (!last || last.released) writeJsonFile(file, { since: new Date().toISOString() });
  return { onHold: true };
}

/** The start after a hold has set everything going: the next one is like any other. */
export function released(dataDir: string, since: string) {
  writeJsonFile(sinceFile(dataDir), { since, released: true });
}

const sinceFile = (dataDir: string) => join(dataDir, "held-since.json");
