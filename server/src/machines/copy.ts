import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { finished } from "node:stream/promises";
import type { CommandPrefix } from "../agents/host-exec";
import { endsWithServer, shellThere } from "./dial";
import { CLIENT } from "./hello";
import { plain } from "./link";

// Copying to and from another machine, over the user's own way to it (the host's prefix, usually ssh), not through its client:
// that one lets no server write what it likes there.

/** How long a machine gets to be reached and to start the script. */
const START_MS = 30_000;
/** How long it may then say and take nothing: removing or counting a big folder is quiet for a while. */
const QUIET_MS = 10 * 60_000;
/** How much of what a script says is kept. */
const MOST_CHARS = 64 * 1024;

type Options = {
  /** What the script reads, once it runs. */
  input?: Readable;
  /**
   * Gets what the script prints, as it is, instead of it being returned. Ended only if the script ends well, and destroyed
   * if it doesn't, so what's half is never taken for the whole.
   */
  output?: Writable;
  /** Told how many bytes of `input` were sent, as they are. */
  onBytes?: (bytes: number) => void;
  signal?: AbortSignal;
  quietMs?: number;
};

/** Runs `script` with the machine's sh, `input` as its stdin, and returns what it printed. Fails with the last thing it said if it does. */
export async function runThere(
  prefix: CommandPrefix,
  script: string,
  { input, output, onBytes, signal, quietMs = QUIET_MS }: Options = {},
): Promise<string> {
  signal?.throwIfAborted();
  const [program, ...args] = shellThere(prefix);
  const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"] });
  endsWithServer(child);
  const { stdin, stdout, stderr } = child;
  for (const stream of [stdin, stdout, stderr]) stream.on("error", () => undefined);
  let errors = "";
  stderr.on("data", (chunk: Buffer) => {
    errors = (errors + chunk).slice(-4000);
  });
  // What it started may still hold the streams open once it's gone.
  const stop = () => {
    for (const stream of [stdin, stdout, stderr]) stream.destroy();
    child.kill();
  };
  signal?.addEventListener("abort", stop, { once: true });
  let wasQuiet = false;
  const quiet = setTimeout(() => {
    wasQuiet = true;
    stop();
  }, quietMs);
  const ended = new Promise<number | null>((resolve, reject) => {
    child.once("error", (e) => reject(new Error(`can't run ${program}: ${e.message}`)));
    child.once("close", resolve);
  });
  // The shell may read ahead of its script, and what it takes is lost to the script: the input waits until it runs.
  // Whatever is printed before that is the machine's greeting.
  const mark = `moving-${randomUUID()}`;
  let printed = Buffer.alloc(0);
  const started = new Promise<void>((resolve, reject) => {
    const late = setTimeout(() => reject(new Error("the machine didn't answer in time")), START_MS);
    let runs = false;
    stdout.on("data", (chunk: Buffer) => {
      quiet.refresh();
      if (runs && output) return;
      printed = Buffer.concat([printed, chunk]).subarray(-MOST_CHARS);
      if (runs) return;
      const at = printed.indexOf(`${mark}\n`);
      if (at >= 0) {
        runs = true;
        printed = printed.subarray(at + mark.length + 1);
        if (output) {
          if (printed.length) output.write(printed);
          // Added while this chunk is handed out, so it gets the ones after.
          stdout.pipe(output, { end: false });
        }
        resolve();
      } else if (printed.includes(`${CLIENT}{`))
        reject(new Error("the SSH key Meatspace uses there only opens the Meatspace client"));
    });
    const over = () => clearTimeout(late);
    ended.then(() => reject(new Error("the machine closed the connection")), reject).finally(over);
  });
  try {
    stdin.write(`{ echo ${mark}; (\n${script}\n); exit $?; }\n`);
    await started.catch((e) => {
      signal?.throwIfAborted();
      if (child.exitCode === null) throw e;
      throw new Error(lastLine(errors) ?? e.message);
    });
    if (input) {
      input.on("data", (chunk: Buffer) => {
        quiet.refresh();
        onBytes?.(chunk.length);
      });
      input.pipe(stdin);
      // It can end before it has read everything: how it ended is what counts then.
      await Promise.race([finished(input), ended]);
    } else stdin.end();
    const code = await ended;
    signal?.throwIfAborted();
    if (wasQuiet) throw new Error("the machine stopped answering");
    if (code !== 0) throw new Error(lastLine(errors) ?? `the machine's shell ended with ${code}`);
    if (!output) return printed.toString("utf8").trim();
    output.end();
    return "";
  } catch (e) {
    output?.destroy(e as Error);
    throw e;
  } finally {
    clearTimeout(quiet);
    signal?.removeEventListener("abort", stop);
    stop();
  }
}

/** The last thing a command said that says something: tar ends with one that doesn't. */
export const lastLine = (text: string) =>
  text
    .split("\n")
    .map((line) => plain(line).trim())
    .findLast((line) => line && !/^tar: (Exiting with failure|Error is not recoverable)/.test(line))
    ?.slice(0, 300);
