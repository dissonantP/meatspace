import { type ChildProcess, spawn } from "node:child_process";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { CommandPrefix } from "../agents/host-exec";
import { type ClientHello, hearClient } from "./hello";
import { plain, type Wire } from "./link";

/** Starts the pipe to the client that runs there. `exec`, so no shell stays in between. */
const ATTACH = 'exec "$HOME/.local/bin/meatspace-client" attach\n';

/** How long a machine gets to be reached and its client to speak. */
const HELLO_MS = 30_000;
/** Between asking the command to end and ending it. */
const GRACE_MS = 3000;

/**
 * What ssh is told before anything the user wrote: it keeps the first value an option gets, but takes a flag (-A). The other machine isn't trusted, so
 * nothing of this one is lent to it, and it has to be the machine it was the first time. A connection of its own, as one
 * shared with the user's shells could have forwards.
 */
export const SSH_OPTIONS = [
  "-T",
  ...[
    "BatchMode=yes",
    "ClearAllForwardings=yes",
    "ForwardAgent=no",
    "ForwardX11=no",
    "Tunnel=no",
    "PermitLocalCommand=no",
    "StrictHostKeyChecking=yes",
    "ControlMaster=no",
    "ControlPath=none",
    "ConnectTimeout=10",
    "ServerAliveInterval=15",
  ].flatMap((option) => ["-o", option]),
];

/** The command that gives a shell on the machine. Only ssh is known here; any other command runs as it is. */
export function shellThere([program = "sh", ...args]: CommandPrefix): [string, ...string[]] {
  const command: [string, ...string[]] = [program, ...(basename(program) === "ssh" ? SSH_OPTIONS : []), ...args];
  command.push("sh");
  return command;
}

/** The commands running now, which end with the server. */
const running = new Set<ChildProcess>();
process.on("exit", () => {
  for (const child of running) child.kill();
});

/** Has the command end with the server. */
export function endsWithServer(child: ChildProcess) {
  running.add(child);
  for (const event of ["error", "close"]) child.once(event, () => running.delete(child));
}

/** The machine was reached, but there's no client on it. */
export class NotInstalledError extends Error {}

/** Why there's no connection, as the last thing the command said: ssh says there what went wrong. */
function whyNot(stderr: string, code: number | null): Error {
  if (code === 127 || /meatspace-client.*(not found|no such file)/i.test(stderr))
    return new NotInstalledError("the Meatspace client isn't installed there");
  const last = stderr
    .split("\n")
    .map((line) => plain(line).trim())
    .findLast(Boolean);
  return new Error(
    last?.slice(0, 300) ??
      (code === null ? "no client answered there" : `the command that reaches it ended with ${code}`),
  );
}

/** Reaches the client through `prefix`; what it says of itself, and the wire to it, on which nothing was said yet. */
export async function dial(prefix: CommandPrefix, signal: AbortSignal): Promise<{ hello: ClientHello; wire: Wire }> {
  const [program, ...args] = shellThere(prefix);
  const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"] });
  const { stdin, stdout, stderr } = child;
  endsWithServer(child);
  let said = "";
  stderr.on("data", (chunk: Buffer) => {
    said = (said + chunk).slice(-2000);
  });
  for (const stream of [stdin, stdout, stderr]) stream.on("error", () => undefined);
  const ended = new Promise<Error>((resolve) => {
    child.once("error", (e) => resolve(new Error(`can't run ${program}: ${e.message}`)));
    child.once("close", (code) => resolve(whyNot(said, code)));
  });
  const end = () => {
    stdin.destroy();
    stdout.destroy();
    stderr.destroy();
    child.kill();
    setTimeout(() => child.kill("SIGKILL"), GRACE_MS).unref();
  };
  signal.addEventListener("abort", end, { once: true });
  void ended.then(() => signal.removeEventListener("abort", end));
  try {
    stdin.write(ATTACH);
    const hello = await hearClient(stdout, HELLO_MS);
    signal.throwIfAborted();
    if (!hello) throw await Promise.race([ended, sleep(GRACE_MS).then(() => whyNot(said, child.exitCode))]);
    return { hello, wire: { input: stdout, output: stdin, end } };
  } catch (e) {
    end();
    throw e;
  }
}
