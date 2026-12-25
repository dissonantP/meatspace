import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("the wire cut under heavy output while input is written doesn't freeze the process", {
  timeout: 60_000,
}, async () => {
  const child = fork(fileURLToPath(new URL("./testing/cut.ts", import.meta.url)), { execArgv: ["--import", "tsx"] });
  let quiet: NodeJS.Timeout | undefined;
  // Killed soon after it goes quiet, as its memory fills fast.
  child.on("message", () => {
    clearTimeout(quiet);
    quiet = setTimeout(() => child.kill("SIGKILL"), 2000);
  });
  const end = await new Promise((resolve) => child.once("exit", (code, signal) => resolve(signal ?? code)));
  clearTimeout(quiet);
  expect(end).toBe(0);
});
