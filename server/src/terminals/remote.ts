import { homedir } from "node:os";
import type { AgentCliId } from "@meatspace/shared";
import { type CommandPrefix, quote } from "../agents/host-exec";

/**
 * Runs here, in the terminal, with the start line as $1 and the command that reaches the host
 * after it. A prefix such as `ssh -T <host>` gives the host's `sh` no terminal and may join its
 * words for the host's login shell (fish, say), so only the word `sh` goes through it and the
 * start line goes on its stdin first; what's typed follows. This terminal is put in raw mode, so
 * keys (Ctrl-C too) reach the host's terminal, which `script` makes there. When the host's shell
 * ends, so does everything here.
 */
const LOCAL = `start=$1; shift
stty raw -echo
{ printf '%s\\n' "$start"; exec cat; } | { "$@"; kill 0; }`;

/**
 * The program for a shell in `cwd` on the host `prefix` runs commands on: `script` gives the
 * host's shell a terminal of its own (its `-q` and `-f` are util-linux's).
 */
export function remoteShell(prefix: CommandPrefix, cwd: string): string[] {
  const start = `cd ${quote(cwd)} || exit; exec script -qf /dev/null`;
  return ["sh", "-c", LOCAL, "sh", start, ...prefix, "sh"];
}

/** Each agent CLI's own login command. */
export const LOGIN_COMMANDS: Record<AgentCliId, readonly string[]> = {
  claude: ["claude", "auth", "login"],
  // The device code flow: the machine has no browser to open.
  codex: ["codex", "login", "--device-auth"],
};

/**
 * How a terminal running `cli`'s login is started on the host `prefix` runs commands on. It's run as a program rather
 * than in a shell; on this machine with the server's own PATH, the one detection found the CLI on.
 */
export function loginProgram(prefix: CommandPrefix, cli: AgentCliId, env: Record<string, string> = {}) {
  const set = Object.entries(env).map(([name, value]) => `${name}=${value}`);
  const reach = prefix.length ? prefix : ["env", `PATH=${process.env.PATH ?? ""}`, ...set];
  return { cwd: homedir(), remote: { argv: [...reach, ...LOGIN_COMMANDS[cli]] } };
}
