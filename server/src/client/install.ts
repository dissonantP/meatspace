import { cpSync, existsSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { claudeAccounts } from "../claude-accounts/here";
import { claudeFolder } from "./app";
import { loadClientConfig, saveClientConfig } from "./config";
import { removeService } from "./service";
import { keptFolder, removeShared } from "./shared-instructions";

// What was installed by deploy/client/install.sh.

/** Where the installed client is, with its Node and the agent CLIs. */
export const dataDir = () => join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "meatspace-client");

/**
 * Removes every version but this one, `current`, which starts next, and `inUse`, that of what runs the agents. Only for
 * the client that runs here.
 */
export function removeOldVersions(inUse?: string) {
  const data = dataDir();
  const versionsKept = [join(data, "current"), join(import.meta.dirname, ".."), ...(inUse ? [inUse] : [])];
  const kept = versionsKept
    .filter(existsSync)
    .flatMap((version) => [realpathSync(version), dirname(dirname(realpathSync(join(version, "bin", "node"))))]);
  const versions = join(data, "versions");
  const others = [
    ...readdirSync(versions).map((name) => join(versions, name)),
    ...readdirSync(data).flatMap((name) => (name.startsWith("node-") ? [join(data, name)] : [])),
  ].filter((path) => !kept.includes(realpathSync(path)));
  for (const path of others) rmSync(path, { recursive: true, force: true });
}

/** Takes the client off this machine: its service, its programs, and its settings in `dir`. */
export async function uninstall(dir: string) {
  await removeService(dir);
  // One started by hand still runs.
  const config = loadClientConfig(dir);
  if (config) saveClientConfig(dir, { ...config, claudeAccounts: false, sharedCode: false });
  // Hooks would go on running with nothing left that could withdraw them.
  removeShared({ claudeDir: claudeFolder(), dir }, { code: true });
  // Once nothing can give it another; and before what says how goes.
  await claudeAccounts().giveBack();
  // The only copies of what shared instructions replaced: they stay, with the attachments.
  const copies = keptFolder(dir);
  const saved = join(homedir(), ".meatspace", "replaced-instructions");
  if (existsSync(copies)) cpSync(copies, saved, { recursive: true });
  for (const path of [dir, dataDir(), join(homedir(), ".local", "bin", "meatspace-client")])
    rmSync(path, { recursive: true, force: true });
  console.log(
    `The Meatspace client is gone from this machine. Your folders, files attached to messages (~/.meatspace), any shared instructions in ~/.claude, and saved Claude logins (~/.meatspace-logins) are still here.${existsSync(saved) ? ` Copies of files they replaced are in ${saved}.` : ""}\nRemove the machine in Meatspace too, in Admin, Ephemeral environments.`,
  );
}
