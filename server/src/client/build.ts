import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** An installed client has its build beside its folder (scripts/pack-client.ts). */
const file = join(import.meta.dirname, "..", "build");

/** Which build this is; undefined for one that wasn't installed, as in development. */
export const BUILD = existsSync(file) ? readFileSync(file, "utf8").trim() : undefined;
