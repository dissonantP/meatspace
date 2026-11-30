import { renameSync, writeFileSync } from "node:fs";

/**
 * Writes `value` as JSON to `file` through a temporary file, so a crash never leaves half a file.
 * Owner-only: Meatspace's state files hold what agents said and did.
 */
export function writeJsonFile(file: string, value: unknown) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}
