import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { MAX_OUTPUT, runCommand } from "./command";

const start = (command: string, rest: { timeoutMs?: number; signal?: AbortSignal } = {}) =>
  runCommand({ command, cwd: tmpdir(), signal: new AbortController().signal, ...rest });

test("only the end of a chatty command's output is kept", async () => {
  const { output, code } = await start(`head -c ${2 * MAX_OUTPUT} /dev/zero | tr '\\0' a; echo end`);
  expect([code, output.length, output.endsWith("aend\n")]).toEqual([0, MAX_OUTPUT, true]);
});

test("a command is stopped at its timeout, also one that ignores being asked to", { timeout: 20_000 }, async () => {
  expect(await start("sleep 60", { timeoutMs: 100 })).toMatchObject({ timedOut: true, signal: "SIGTERM" });
  expect(await start("trap '' TERM; sleep 60", { timeoutMs: 100 })).toMatchObject({
    timedOut: true,
    signal: "SIGKILL",
  });
});
