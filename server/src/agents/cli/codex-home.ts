import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";

/** This machine's own secret, the same from one start to the next. */
function machineSecret(): string {
  try {
    return readFileSync("/etc/machine-id", "utf8").trim();
  } catch {
    return `${hostname()} ${homedir()}`;
  }
}

/**
 * The permission profile of the Ask mode: the space's folder, read only, and no network. Its name can't be
 * guessed, so that a folder's own `.codex/config.toml`, which Codex merges over ours, can't redefine it, and
 * stays the same, as a saved session is loaded with the profile it had.
 */
export const ASK_PROFILE = `meatspace_ask_${createHash("sha256").update(machineSecret()).digest("hex").slice(0, 16)}`;

/**
 * Meatspace's own Codex folder (its CODEX_HOME), so that what it configures, and what a session is allowed for
 * good, stays out of the user's `~/.codex`. Only the login is shared, by a link: Codex writes through it.
 *
 * The profile has to be in a config file (Codex lists no profile given any other way). Codex's own read-only
 * mode lets a command read any file, keys and logins included; this one only what's listed.
 */
export function codexHome(
  { dir, claudeDir, attachments }: { dir: string; claudeDir: string; attachments: string },
  env: NodeJS.ProcessEnv,
): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const login = join(dir, "auth.json");
  rmSync(login, { force: true });
  symlinkSync(join(env.CODEX_HOME || join(homedir(), ".codex"), "auth.json"), login);
  // Codex runs its own binary inside the sandbox.
  const codex = dirname(dirname(createRequire(import.meta.url).resolve("@openai/codex/package.json")));
  const readable = [codex, join(claudeDir, "skills"), attachments];
  writeFileSync(
    join(dir, "config.toml"),
    [
      `default_permissions = "${ASK_PROFILE}"`,
      `[permissions.${ASK_PROFILE}.filesystem]`,
      '":minimal" = "read"',
      ...readable.map((path) => `${JSON.stringify(path)} = "read"`),
      `[permissions.${ASK_PROFILE}.filesystem.":workspace_roots"]`,
      '"." = "read"',
      `[permissions.${ASK_PROFILE}.network]`,
      "enabled = false",
      "",
    ].join("\n"),
  );
  return dir;
}

/**
 * Records `cwd` as untrusted in Meatspace's Codex folder, before a session there. codex-acp otherwise trusts
 * the folder it's given, and a trusted folder's `.codex/config.toml` is loaded: its MCP servers then run,
 * outside the sandbox, as soon as the session starts.
 */
export function distrust(home: string, cwd: string) {
  const file = join(home, "config.toml");
  // A path of the folder that isn't there is refused by Codex itself.
  for (const folder of new Set([cwd, existsSync(cwd) ? realpathSync(cwd) : cwd])) {
    const table = `[projects.${JSON.stringify(folder)}]`;
    if (!readFileSync(file, "utf8").includes(table)) appendFileSync(file, `${table}\ntrust_level = "untrusted"\n`);
  }
}
