import { AsyncLocalStorage } from "node:async_hooks";

/**
 * How long one of our tools may take, not counting time spent waiting for the user. Claude Code's own limits are off
 * (TOOL_TIMES in ../agents/cli/claude.ts), so a stuck tool ends here and a slow answer from the user never fails a call.
 * Codex still gives a call 5 minutes in all.
 */
export const TOOL_LIMIT_MS = 10 * 60_000;

type Clock = { pause(): void; resume(): void };
const current = new AsyncLocalStorage<Clock>();

/**
 * Runs `run`, and fails once it has taken `limitMs` by itself. It can't be stopped then, so what it was doing may still
 * be done.
 */
export async function withTimeLimit<T>(run: () => T | Promise<T>, limitMs = TOOL_LIMIT_MS): Promise<T> {
  let left = limitMs;
  let since = 0;
  let waits = 0;
  let timer: NodeJS.Timeout | undefined;
  let fail: (e: Error) => void = () => undefined;
  const tooLong = new Promise<never>((_, reject) => {
    fail = reject;
  });
  const go = () => {
    since = performance.now();
    timer = setTimeout(
      () =>
        fail(
          new Error(
            `Meatspace gave up on this after ${Math.round(limitMs / 60_000)} minutes. It may still be done: check before trying again.`,
          ),
        ),
      left,
    );
  };
  const clock: Clock = {
    pause() {
      if (waits++) return;
      clearTimeout(timer);
      left -= performance.now() - since;
    },
    resume() {
      if (!--waits) go();
    },
  };
  go();
  try {
    return await Promise.race([current.run(clock, async () => run()), tooLong]);
  } finally {
    // A wait that ends after this mustn't start it again.
    waits = Number.POSITIVE_INFINITY;
    clearTimeout(timer);
  }
}

/** Waits for the user's answer, which doesn't count towards the limit of the tool call it's for, if any. */
export async function waitingForUser<T>(answer: Promise<T>): Promise<T> {
  const clock = current.getStore();
  clock?.pause();
  try {
    return await answer;
  } finally {
    clock?.resume();
  }
}
