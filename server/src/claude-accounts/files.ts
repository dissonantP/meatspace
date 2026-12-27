import { randomBytes } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";

/** A failure whose message is safe to show and log: one from parsing a login file quotes its tokens. */
export class AccountError extends Error {}

/** Claude Code held its locks for too long. */
export class BusyError extends AccountError {}

type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The JSON object in `path`; undefined if there's no file. */
export function readObject(path: string): Json | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new AccountError(`${path} can't be read`);
  }
  try {
    const value: unknown = JSON.parse(text);
    if (isObject(value)) return value;
  } catch {
    // Not said why: the parser quotes what it read.
  }
  throw new AccountError(`${path} isn't a JSON object`);
}

/**
 * Writes `value` as a new file renamed over `path` (over its target, if it's a link), with the mode the old
 * one had, else for its owner alone.
 */
export function writeObject(path: string, value: Json) {
  const old = lstatSync(path, { throwIfNoEntry: false });
  const target = old?.isSymbolicLink() ? realpathSync(path) : path;
  const mode = (lstatSync(target, { throwIfNoEntry: false })?.mode ?? 0o600) & 0o777;
  const next = `${target}.tmp.${randomBytes(6).toString("hex")}`;
  const file = openSync(next, "wx", 0o600);
  try {
    fchmodSync(file, mode);
    writeSync(file, JSON.stringify(value, null, 2));
    closeSync(file);
    renameSync(next, target);
  } catch (e) {
    rmSync(next, { force: true });
    throw new AccountError(`${path} can't be written (${(e as NodeJS.ErrnoException).code ?? "error"})`);
  }
}
