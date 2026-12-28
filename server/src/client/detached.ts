import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { endProcess } from "../agents/holder-update";
import { writeJsonFile } from "../json-file";
import { lockedBy } from "../lock";
import { isRunning } from "./socket";

// The client on a Linux with no service manager (a container, say): processes of their own. Nothing starts them with the
// machine; Meatspace does when it connects (`attach`), and the client starts what runs the agents.

/** As systemd's sd_booted() has it. */
export const hasNoServiceManager = () => process.platform === "linux" && !existsSync("/run/systemd/system");

/** What a service's file would say: the environment the client gets. It's there while the client is installed. */
const startFile = (dir: string) => join(dir, "start.json");

export const isInstalled = (dir: string) => existsSync(startFile(dir));
export const keepStartEnv = (dir: string, env: Record<string, string>) => writeJsonFile(startFile(dir), env);
export const forgetStartEnv = (dir: string) => rmSync(startFile(dir), { force: true });

/** What a service manager would give it of whoever starts it; the rest of theirs is their session's. */
const PASSED_ON =
  /^(HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TZ|TMPDIR|(HTTPS?|NO|ALL)_PROXY|SSL_CERT_(FILE|DIR)|NODE_EXTRA_CA_CERTS)$/i;

/** The environment of a client installed here, whoever started it: the installer, Meatspace, or a supervisor. */
export function takeStartEnv(dir: string) {
  if (!hasNoServiceManager() || !isInstalled(dir)) return;
  const saved: Record<string, string> = JSON.parse(readFileSync(startFile(dir), "utf8"));
  for (const name of Object.keys(process.env)) if (!PASSED_ON.test(name)) delete process.env[name];
  Object.assign(process.env, saved);
}

/** On its own: in a session of its own, so it goes on when whoever started it ends, and saying what it says into `log`. */
function startApart(command: string, args: string[], log: string): ChildProcess {
  const out = openSync(log, "a", 0o600);
  const child = spawn(command, args, { detached: true, stdio: ["ignore", out, out], cwd: homedir() });
  closeSync(out);
  child.on("error", (e) => console.error(`${command} couldn't be started: ${e.message}`));
  child.unref();
  return child;
}

export const clientLog = (dir: string) => join(dir, "client.log");

/** The installed version's Node, for its `program`. */
const nodeFor = (program: string) => join(dirname(program), "..", "bin", "node");

/** How long a client gets to come up. */
const START_MS = 10_000;

/** Starts the client installed here, unless one runs; `program` is its main.js. After `takeStartEnv`. */
export async function startClient(dir: string, program: string) {
  if (await isRunning(dir)) return;
  const child = startApart(nodeFor(program), [program, "run", "--agents-apart"], clientLog(dir));
  for (let until = Date.now() + START_MS; Date.now() < until && child.exitCode === null; await sleep(100))
    if (await isRunning(dir)) return;
}

/** Ends the client, whoever started it. */
export async function stopClient(dir: string) {
  const pid = lockedBy(dir, "client");
  if (pid !== undefined) await endProcess(pid);
}

/**
 * Starts what runs the agents, for a client that dials it and gets no answer. It ends by itself if one runs already, and
 * there's no second start while the first one still goes.
 */
export function agentsStarter(folder: string, program: string): () => void {
  let child: ChildProcess | undefined;
  return () => {
    if (child && child.exitCode === null && child.signalCode === null) return;
    // No core dumps: the chats are in its memory.
    const args = ["-c", 'ulimit -c 0; exec "$@"', "sh", nodeFor(program), program, folder, "--needs-modes"];
    child = startApart("/bin/sh", args, join(dirname(folder), "agents.log"));
  };
}

export async function stopAgents(folder: string) {
  const pid = lockedBy(folder, "holder");
  if (pid !== undefined) await endProcess(pid);
}
