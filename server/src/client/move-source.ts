import { readFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { resolveWorkingFolder } from "../agents/registry";
import { look, SourceRequest, state, writeTar } from "../spaces/move-source";
import { claudeFolder } from "./app";
import { attachmentsFolder } from "./attachments";
import { GIT_ENV } from "./work";

// Reads what a move of a space copies from this machine. Meatspace starts it over the user's own SSH, not over the
// client's connection, when the user moves a space away from here. Only the allowed folders are read.

/** The request is on stdin; the answer goes to stdout, as JSON or as the tar asked for. */
export async function moveSource(dir: string, folders: readonly string[]) {
  // A repo's own settings can name programs, and agents write here: none of them runs for what's read.
  Object.assign(process.env, GIT_ENV);
  const req = SourceRequest.parse(JSON.parse(await text(process.stdin)));
  const claudeDir = serviceClaudeDir(dir) ?? claudeFolder();
  const options = {
    claudeDir,
    attachments: attachmentsFolder(),
    ownFolders: [dir, claudeDir, join(dir, "codex-home")],
    resolveFolder: (path: string) => resolveWorkingFolder(path, folders),
    staging: join(dir, "moves"),
  };
  if (req.kind === "look") process.stdout.write(JSON.stringify(await look(options, req)));
  else if (req.kind === "state") process.stdout.write(JSON.stringify(await state(options, req.folder)));
  else await writeTar(options, req, process.stdout);
}

/** The Claude folder the client's service was told of: an SSH command may not be. */
function serviceClaudeDir(dir: string): string | undefined {
  try {
    const saved = JSON.parse(readFileSync(join(dir, "service.json"), "utf8")) as { CLAUDE_CONFIG_DIR?: unknown };
    return typeof saved.CLAUDE_CONFIG_DIR === "string" ? saved.CLAUDE_CONFIG_DIR : undefined;
  } catch {
    return undefined;
  }
}
