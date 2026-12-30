// Every test run (vitest and Playwright) gets one temp root, and TMPDIR points inside it, so
// whatever tests and the processes they spawn make with tmpdir() is removed with the root when
// the run exits, and programs still running from it are stopped. Roots left by killed runs
// (whose process is gone) are removed the same way at the next start.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const prefix = "meatspace-test-";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Kills the programs started with `root` as their TMPDIR, as far as Linux's /proc tells. */
function stopPrograms(root: string) {
  let pids: string[] = [];
  try {
    pids = readdirSync("/proc").filter((name) => /^\d+$/.test(name));
  } catch {}
  for (const pid of pids.map(Number)) {
    if (pid === process.pid) continue;
    try {
      if (readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`TMPDIR=${root}`))
        process.kill(pid, "SIGKILL");
    } catch {} // Gone, or another user's.
  }
}

function drop(root: string) {
  stopPrograms(root);
  rmSync(root, { recursive: true, force: true, maxRetries: 3 }); // A killed program may still be writing.
}

export function makeRoot() {
  const base = tmpdir();
  for (const name of readdirSync(base)) {
    if (!name.startsWith(prefix)) continue;
    const pid = Number(name.slice(prefix.length).split("-")[0]);
    if (pid && !alive(pid)) drop(join(base, name));
  }
  const root = mkdtempSync(join(base, `${prefix}${process.pid}-`));
  process.on("exit", () => drop(root));
  return root;
}
