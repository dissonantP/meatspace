import { cpSync, existsSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { removeService } from "./service";
import { keptFolder } from "./shared-instructions";

// What was installed by deploy/client/install.sh.

/** Where the installed client is, with its Node and the agent CLIs. */
export const dataDir = () => join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "meatspace-client");

/** Removes every version but this one and `current`, which starts next. Only for the client that runs here. */
export function removeOldVersions() {
  const data = dataDir();
  const kept = [join(data, "current"), join(import.meta.dirname, "..")].flatMap((version) => [
    realpathSync(version),
    dirname(dirname(realpathSync(join(version, "bin", "node")))),
  ]);
  const versions = join(data, "versions");
  const others = [
    ...readdirSync(versions).map((name) => join(versions, name)),
    ...readdirSync(data).flatMap((name) => (name.startsWith("node-") ? [join(data, name)] : [])),
  ].filter((path) => !kept.includes(realpathSync(path)));
  for (const path of others) rmSync(path, { recursive: true, force: true });
}

/** Takes the client off this machine: its service, its programs, and its settings in `dir`. */
export function uninstall(dir: string) {
  removeService();
  // The only copies of what shared instructions replaced: they stay, with the attachments.
  const copies = keptFolder(dir);
  const saved = join(homedir(), ".meatspace", "replaced-instructions");
  if (existsSync(copies)) cpSync(copies, saved, { recursive: true });
  for (const path of [dir, dataDir(), join(homedir(), ".local", "bin", "meatspace-client")])
    rmSync(path, { recursive: true, force: true });
  console.log(
    `The Meatspace client is gone from this machine. Your folders, files attached to messages (~/.meatspace), and any shared instructions in ~/.claude, are still here.${existsSync(saved) ? ` Copies of files they replaced are in ${saved}.` : ""}\nRemove the machine in Meatspace too, in Admin, Hosts.`,
  );
}
