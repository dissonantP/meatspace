import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeBox } from "../../machines/testing/box";
import { startClient } from "../../machines/testing/sleeper";

// A vendor of machines, for tests, made of plain commands: `create <folder>` makes a folder with a home of its own and a
// client running in it, `delete <folder>` stops it and removes it. connect.sh beside this reaches one.

const [command, folder] = process.argv.slice(2) as [string, string];
const pid = join(folder, "pid");

if (command === "create") {
  const [dir, home] = [join(folder, "client"), join(folder, "home")];
  for (const d of [dir, home]) mkdirSync(d, { recursive: true });
  console.log("making a machine");
  fakeBox(dir, home);
  writeFileSync(pid, String(startClient(dir).group));
  console.log("it's up");
} else if (command === "delete") {
  process.kill(-Number(readFileSync(pid, "utf8")), "SIGKILL");
  rmSync(folder, { recursive: true, force: true });
} else throw new Error(`create or delete, not ${command}`);
