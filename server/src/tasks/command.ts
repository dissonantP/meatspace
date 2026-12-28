import { spawn } from "node:child_process";

// How a scheduled command runs, on Meatspace's machine and, by its client, on another.

/** The most of a command's output kept: the end of it, so a chatty one can't fill memory. */
export const MAX_OUTPUT = 64 * 1024;

/** How long a stopped command has to end before it's killed. */
const KILL_AFTER_MS = 5000;

export type CommandRun = { code: number | null; signal?: string; output: string; timedOut?: boolean };

export type CommandStart = {
  command: string;
  cwd: string;
  timeoutMs?: number;
  /** Aborting it stops the command. */
  signal: AbortSignal;
};

/** Runs `sh -c command` in `cwd` in its own process group, all of which a stop or the timeout ends. */
export function runCommand({ command, cwd, timeoutMs, signal }: CommandStart): Promise<CommandRun> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn("sh", ["-c", command], { cwd, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let output = "";
    let timedOut = false;
    let kill: NodeJS.Timeout | undefined;
    const take = (chunk: string) => {
      output = (output + chunk).slice(-MAX_OUTPUT);
    };
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", take);
    const stop = () => {
      signalGroup(child.pid, "SIGTERM");
      kill ??= setTimeout(() => {
        signalGroup(child.pid, "SIGKILL");
        // What left the group may still hold the pipes, which the run doesn't wait for.
        child.stdout.destroy();
        child.stderr.destroy();
      }, KILL_AFTER_MS);
    };
    const late =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            stop();
          }, timeoutMs);
    signal.addEventListener("abort", stop);
    const done = () => {
      clearTimeout(late);
      clearTimeout(kill);
      // Stopped, and the shell has gone: nothing it started stays, whatever it does with SIGTERM.
      if (kill) signalGroup(child.pid, "SIGKILL");
      signal.removeEventListener("abort", stop);
    };
    child.on("error", (e) => {
      done();
      reject(e);
    });
    child.on("close", (code, killedBy) => {
      done();
      resolve({ code, output, ...(killedBy && { signal: killedBy }), ...(timedOut && { timedOut }) });
    });
  });
}

function signalGroup(pid: number | undefined, signal: NodeJS.Signals) {
  try {
    if (pid) process.kill(-pid, signal);
  } catch (e) {
    // It may have exited just now.
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
}
