// Every test run gets one temp root, and TMPDIR points inside it, so whatever tests and
// the processes they spawn make with tmpdir() is removed with the root when the run exits.
// Roots left by killed runs (whose process is gone) are removed at the next start.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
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

export function makeRoot() {
  const base = tmpdir();
  for (const name of readdirSync(base)) {
    if (!name.startsWith(prefix)) continue;
    const pid = Number(name.slice(prefix.length).split("-")[0]);
    if (pid && !alive(pid)) rmSync(join(base, name), { recursive: true, force: true });
  }
  const root = mkdtempSync(join(base, `${prefix}${process.pid}-`));
  process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  return root;
}
