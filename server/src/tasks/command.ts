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

export type ProcessStart = Omit<CommandStart, "command"> & {
  /** A shell command line, or words to run as they are. */
  command: string | readonly [string, ...string[]];
  /** What it reads on stdin. */
  input?: string;
  /** Told what's kept of the output each time there's more. */
  onOutput?: (output: string) => void;
};

/** Runs the command in `cwd` in its own process group, all of which a stop or the timeout ends. */
export function runCommand({ command, cwd, input, onOutput, timeoutMs, signal }: ProcessStart): Promise<CommandRun> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const [program, ...args] = typeof command === "string" ? (["sh", "-c", command] as const) : command;
    const stdin = input === undefined ? "ignore" : "pipe";
    const child = spawn(program, args, { cwd, stdio: [stdin, "pipe", "pipe"], detached: true });
    // One that ends without reading all of it is told apart by its exit code.
    child.stdin?.on("error", () => undefined).end(input);
    let output = "";
    let timedOut = false;
    let kill: NodeJS.Timeout | undefined;
    const take = (chunk: string) => {
      output = (output + chunk).slice(-MAX_OUTPUT);
      onOutput?.(output);
    };
    for (const stream of [child.stdout, child.stderr]) stream?.setEncoding("utf8").on("data", take);
    const stop = () => {
      signalGroup(child.pid, "SIGTERM");
      kill ??= setTimeout(() => {
        signalGroup(child.pid, "SIGKILL");
        // What left the group may still hold the pipes, which the run doesn't wait for.
        child.stdout?.destroy();
        child.stderr?.destroy();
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
