import {
  closeSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
} from "node:fs";
import { cp, mkdir, readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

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

/**
 * The text of session `id`'s Claude Code transcript, or "" if there's none: the complete record of which
 * background agents ended, see `endedSubagentIds`.
 */
export function readTranscript(projectsDir: string, id: string): string {
  const file = transcriptPath(projectsDir, id);
  return file ? readFileSync(file, "utf8") : "";
}

/** The part of a transcript its first messages are usually in, with the folder it was started in. */
const HEAD_BYTES = 1024 * 1024;

/** The folder the session of the transcript `file` was started in, if it says. */
export function startedIn(file: string): string | undefined {
  // A long first message has it further on.
  return cwdIn(headOf(file)) ?? cwdIn(readFileSync(file, "utf8"));
}

function headOf(file: string): string {
  const head = Buffer.alloc(HEAD_BYTES);
  const fd = openSync(file, "r");
  try {
    return head.toString("utf8", 0, readSync(fd, head, 0, HEAD_BYTES, 0));
  } finally {
    closeSync(fd);
  }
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
