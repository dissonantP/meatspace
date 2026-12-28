import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { lockedBy, takeLock } from "./lock";

test("one holds it at a time, and it's free once that one is killed", async () => {
  const folder = mkdtempSync(join(tmpdir(), "lock-"));
  const script = `import { DatabaseSync } from "node:sqlite";
    import { writeFileSync } from "node:fs";
    const db = new DatabaseSync(${JSON.stringify(join(folder, "a.lock"))});
    db.exec("BEGIN EXCLUSIVE");
    writeFileSync(${JSON.stringify(join(folder, "a.pid"))}, String(process.pid));
    console.log("held");
    setInterval(() => db, 1000);`;
  const other = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  await once(other.stdout, "data");
  expect(takeLock(folder, "a")).toBeUndefined();
  expect(lockedBy(folder, "a")).toBe(other.pid);
  other.kill("SIGKILL");
  await once(other, "exit");
  expect(lockedBy(folder, "a")).toBeUndefined();
  const unlock = takeLock(folder, "a");
  expect(lockedBy(folder, "a")).toBe(process.pid);
  unlock?.();
  expect(lockedBy(folder, "a")).toBeUndefined();
});
