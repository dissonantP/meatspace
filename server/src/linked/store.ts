import { existsSync, readFileSync } from "node:fs";
import type { z } from "zod";
import { writeJsonFile } from "../json-file";

/** One side of the links' state, in a file of its own, read once and written at every change. */
export function stored<T>(file: string, schema: z.ZodType<T>, empty: () => T) {
  const value = existsSync(file) ? schema.parse(JSON.parse(readFileSync(file, "utf8"))) : empty();
  return { value, save: () => writeJsonFile(file, value) };
}
