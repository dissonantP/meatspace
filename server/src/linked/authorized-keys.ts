import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

// The account's `~/.ssh/authorized_keys` is the user's own, kept by hand: a line is only ever added at its end, or
// exactly the line that was added taken out, and the rest and the file's permissions stay.

const fileIn = (home: string) => join(home, ".ssh", "authorized_keys");

/** The file's mode and text; undefined if there's none. One that isn't a plain file of this user's is left alone. */
function read(file: string): { mode: number; text: string } | undefined {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.uid !== process.getuid?.())
    throw new Error(`${file} isn't a file of yours (a link, perhaps), so it's left as it is`);
  return { mode: stat.mode & 0o777, text: readFileSync(file, "utf8") };
}

export function addKeyLine(home: string, line: string): void {
  if (/[\r\n]/.test(line)) throw new Error("a line for authorized_keys can't hold a line break");
  const file = fileIn(home);
  const before = read(file);
  if (before?.text.split("\n").includes(line)) return;
  mkdirSync(join(home, ".ssh"), { recursive: true, mode: 0o700 });
  const start = before?.text && !before.text.endsWith("\n") ? "\n" : "";
  const flag = constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW;
  const at = openSync(file, flag, 0o600);
  try {
    writeSync(at, `${start}${line}\n`);
  } finally {
    closeSync(at);
  }
}

export function removeKeyLine(home: string, line: string): void {
  const file = fileIn(home);
  const before = read(file);
  const lines = before?.text.split("\n");
  if (!before || !lines?.includes(line)) return;
  const next = `${file}.meatspace`;
  // One left by a crash goes first; `wx` still refuses to follow anything put there.
  rmSync(next, { force: true });
  writeFileSync(next, lines.filter((l) => l !== line).join("\n"), { mode: before.mode, flag: "wx" });
  chmodSync(next, before.mode);
  renameSync(next, file);
}
