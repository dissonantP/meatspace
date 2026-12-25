import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";

/** Where Claude Code keeps the transcripts of sessions started in `cwd`: it names the folder after the path. */
const projectDir = (projectsDir: string, cwd: string) => join(projectsDir, cwd.replace(/[^a-zA-Z0-9]/g, "-"));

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
