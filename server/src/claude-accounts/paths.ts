import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

/** The store's folder name: a path through a folder of this name is private wherever it is. */
export const STORE_NAME = ".meatspace-logins";

/** The server's own Claude folder, told here: it takes its settings out of its environment once read. */
let serverDir: string | undefined;
export const useClaudeDir = (dir: string) => {
  serverDir = dir;
};

export type ClaudePaths = {
  /** Claude Code's folder, which its token refresh locks. */
  claudeDir: string;
  credentials: string;
  /** `.claude.json`, which names the account. */
  claudeJson: string;
  /** Where the saved logins are. */
  store: string;
};

/**
 * Where this machine's Claude login and saved logins are, as Claude Code finds its own: in
 * `CLAUDE_CONFIG_DIR`, else `~/.claude` and `~/.claude.json`. `claudeDir` is the server's own setting for
 * Claude's folder (MEATSPACE_CLAUDE_DIR): one that's elsewhere (tests, a second instance) goes first and keeps
 * everything in it, so that such a server never touches the real login.
 */
export function claudePaths(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  claudeDir = serverDir ?? env.MEATSPACE_CLAUDE_DIR,
): ClaudePaths {
  const usual = join(home, ".claude");
  const own = claudeDir && resolve(claudeDir) !== usual ? claudeDir : env.CLAUDE_CONFIG_DIR;
  const dir = resolve(own ?? usual);
  return {
    claudeDir: dir,
    credentials: join(dir, ".credentials.json"),
    claudeJson: own ? join(dir, ".claude.json") : join(home, ".claude.json"),
    store: join(own ? dir : home, STORE_NAME),
  };
}

/** `path` with its links followed, as far as it's there. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(real(parent), basename(path));
  }
}

/**
 * Whether a path (given by its real one) is a saved login, or a live one: never read, written, listed or
 * copied for anyone through Meatspace. For looking at many paths at once; else `isPrivatePath`.
 */
export function privateMatcher(env: NodeJS.ProcessEnv = process.env, home = homedir()): (at: string) => boolean {
  const { credentials, claudeJson, store } = claudePaths(env, home);
  const codex = join(env.CODEX_HOME || join(home, ".codex"), "auth.json");
  // The usual places too, whatever this process is set to.
  const usual = [join(home, ".claude", ".credentials.json"), join(home, ".claude.json")];
  const files = new Set([credentials, claudeJson, codex, ...usual].map(real));
  const root = real(store);
  // A file being written beside a login file holds the same.
  const login = (at: string) => files.has(at.replace(/\.tmp\.[\w.]+$/, ""));
  return (at) => at.split(sep).includes(STORE_NAME) || at === root || at.startsWith(root + sep) || login(at);
}

export const isPrivatePath = (path: string, env?: NodeJS.ProcessEnv, home?: string): boolean =>
  privateMatcher(env, home)(real(resolve(path)));
