import { execFile } from "node:child_process";
import { plain } from "./link";

/** What the user has set for a machine that sleeps (see ClientHostSettings). */
export type Sleep = {
  maySleep?: boolean | undefined;
  /** Run on this machine before connecting to one that was let go, for one that connecting doesn't wake. */
  wakeCommand?: readonly string[] | undefined;
  /** Run on this machine once one was let go. */
  sleepCommand?: readonly string[] | undefined;
};

const COMMAND_MS = 2 * 60_000;
/** How much of what a failed one said is shown. */
const SAID = 500;

/** Runs the user's command, without a shell; why it failed, in its own last words, if it did. */
export const runPower = (words: readonly string[], signal: AbortSignal, ms = COMMAND_MS) =>
  new Promise<string | undefined>((done) => {
    const [command, ...args] = words as [string, ...string[]];
    execFile(command, args, { signal, timeout: ms }, (error, stdout, stderr) => {
      if (!error) return done(undefined);
      const said = plain((stderr || stdout).trim()).slice(-SAID);
      done(said || (error.killed ? "it took too long" : plain(error.message).slice(0, SAID)));
    });
  });
