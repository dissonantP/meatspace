import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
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

/**
 * The text of session `id`'s Claude Code transcript, wherever its folder is (a space can have moved), or "" if
 * there's none: the complete record of which background agents ended, see `endedSubagentIds`.
 */
export function readTranscript(projectsDir: string, id: string): string {
  for (const dir of readdirSync(projectsDir, { withFileTypes: true })) {
    const file = join(projectsDir, dir.name, `${id}.jsonl`);
    if (dir.isDirectory() && existsSync(file)) return readFileSync(file, "utf8");
  }
  return "";
}
