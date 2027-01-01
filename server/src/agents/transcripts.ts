import {
  closeSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
} from "node:fs";
import { cp, mkdir, readdir, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setImmediate } from "node:timers/promises";

/** Where Claude Code keeps the transcripts of sessions started in `cwd`: it names the folder after the path. */
export const projectName = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");
const projectDir = (projectsDir: string, cwd: string) => join(projectsDir, projectName(cwd));

/**
 * Copies session `id`'s transcript (and the folder of its sub-agents and tool results) from the folder `from`'s
 * Claude project to `to`'s, so the session can be loaded with `to` as its working folder. Copied, not moved,
 * so a later load from `from` still finds it; one already there is left as it is.
 */
export function copyTranscript(projectsDir: string, id: string, from: string, to: string) {
  const [source, target] = [projectDir(projectsDir, from), projectDir(projectsDir, to)];
  if (source === target || !existsSync(join(source, `${id}.jsonl`))) return;
  mkdirSync(target, { recursive: true });
  for (const name of [`${id}.jsonl`, id]) {
    if (existsSync(join(source, name)))
      cpSync(join(source, name), join(target, name), { recursive: true, force: false });
  }
}

/**
 * Writes session `id`'s transcript (and the folder of its sub-agents and tool results) to the folder `out`, for a machine
 * where the session's folder `from` is at `to`: a client there tells whose session it is by the folders its lines name.
 */
export async function writeMovedTranscript(
  projectsDir: string,
  id: string,
  { from, to, out }: { from: string; to: string; out: string },
): Promise<void> {
  const file = transcriptPath(projectsDir, id);
  if (!file) return;
  await mkdir(out, { recursive: true });
  const moved = (cwd: string) => (cwd === from || cwd.startsWith(`${from}/`) ? join(to, relative(from, cwd)) : to);
  await rewriteCwd(file, join(out, `${id}.jsonl`), moved);
  const folder = join(dirname(file), id);
  if (!existsSync(folder)) return;
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const source = join(entry.parentPath, entry.name);
    const target = join(out, id, relative(folder, source));
    await mkdir(dirname(target), { recursive: true });
    if (entry.name.endsWith(".jsonl")) await rewriteCwd(source, target, moved);
    else await cp(source, target);
  }
}

/** Copies a transcript with the folder each line says it was written in changed by `moved`; what else it says stays. */
async function rewriteCwd(file: string, target: string, moved: (cwd: string) => string) {
  const rewritten = async function* () {
    for await (const line of linesOf(file)) yield `${line.includes('"cwd"') ? withCwd(line, moved) : line}\n`;
  };
  await pipeline(Readable.from(rewritten()), createWriteStream(target, { mode: 0o600 }));
}

/** The file's lines, which only a \n ends: node's readline also splits at characters that JSON leaves as they are. */
async function* linesOf(file: string) {
  let rest: string[] = [];
  for await (const chunk of createReadStream(file, "utf8")) {
    const [first = "", ...more] = (chunk as string).split("\n");
    rest.push(first);
    if (!more.length) continue;
    yield rest.join("");
    rest = [more.pop() ?? ""];
    yield* more;
  }
  const last = rest.join("");
  if (last) yield last;
}

function withCwd(line: string, moved: (cwd: string) => string): string {
  try {
    const entry = JSON.parse(line) as { cwd?: unknown };
    return typeof entry.cwd === "string" ? JSON.stringify({ ...entry, cwd: moved(entry.cwd) }) : line;
  } catch {
    // The last line may be cut off.
    return line;
  }
}

/** The file of session `id`'s Claude Code transcript, wherever its folder is (a space can have moved), if there is one. */
export function transcriptPath(projectsDir: string, id: string): string | undefined {
  // There's no projects folder until Claude Code has run here.
  if (!existsSync(projectsDir)) return undefined;
  for (const dir of readdirSync(projectsDir, { withFileTypes: true })) {
    const file = join(projectsDir, dir.name, `${id}.jsonl`);
    if (dir.isDirectory() && existsSync(file)) return file;
  }
  return undefined;
}

const NOTICE = "<task-notification>";
/** The notices read so far from each transcript, and up to which byte: a long one takes seconds to read whole. */
const noticesRead = new Map<string, { at: number; notices: string[]; reading: Promise<unknown> }>();

/**
 * The `<task-notification>`s in session `id`'s Claude Code transcript, as written there: the complete record of which
 * background agents ended, see `endedSubagentIds`. Read a piece at a time, as a transcript can be longer than a string,
 * and only what was added since the last time.
 */
export async function readNotices(projectsDir: string, id: string): Promise<string> {
  const file = transcriptPath(projectsDir, id);
  if (!file) return "";
  const read = noticesRead.get(file) ?? { at: 0, notices: [], reading: Promise.resolve() };
  noticesRead.set(file, read);
  const reading = read.reading.then(() => readOn(file, read));
  read.reading = reading.catch(() => undefined);
  await reading;
  return read.notices.join("\n");
}

async function readOn(file: string, read: { at: number; notices: string[] }) {
  // Written anew.
  if ((await stat(file)).size < read.at) Object.assign(read, { at: 0, notices: [] });
  for (const { lines, end } of wholeLines(file, read.at)) {
    if (lines.includes(NOTICE))
      for (const [notice] of lines.toString("utf8").matchAll(/<task-notification>[\s\S]*?<\/task-notification>/g))
        read.notices.push(notice);
    read.at = end;
    // Everything else goes on between two pieces.
    await setImmediate();
  }
}

const PIECE_BYTES = 1024 * 1024;

/**
 * The transcript's lines from byte `from` on, about a megabyte of them at a time, each with the byte it ends at: the
 * whole can be longer than a string may be. Without a last line that's still being written.
 */
export function* wholeLines(file: string, from = 0): Generator<{ lines: Buffer; end: number }> {
  const fd = openSync(file, "r");
  try {
    let rest: Buffer[] = [];
    let end = from;
    for (let at = from; ; ) {
      const piece = Buffer.allocUnsafe(PIECE_BYTES);
      const size = readSync(fd, piece, 0, PIECE_BYTES, at);
      if (!size) return;
      at += size;
      const cut = piece.subarray(0, size).lastIndexOf("\n") + 1;
      if (cut) {
        const lines = Buffer.concat([...rest, piece.subarray(0, cut)]);
        rest = [];
        end += lines.length;
        yield { lines, end };
      }
      if (cut < size) rest.push(piece.subarray(cut, size));
    }
  } finally {
    closeSync(fd);
  }
}

/** The folder the session of the transcript `file` was started in, if it says. It's in one of the first lines. */
export function startedIn(file: string): string | undefined {
  for (const { lines } of wholeLines(file)) {
    const cwd = cwdIn(lines.toString("utf8"));
    if (cwd !== undefined) return cwd;
  }
  return undefined;
}

function cwdIn(text: string): string | undefined {
  for (const line of text.split("\n")) {
    if (!line.includes('"cwd"')) continue;
    try {
      const { cwd } = JSON.parse(line) as { cwd?: unknown };
      if (typeof cwd === "string") return cwd;
    } catch {
      // The last line may be cut off.
    }
  }
  return undefined;
}
