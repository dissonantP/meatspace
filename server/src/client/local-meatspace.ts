import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// A Meatspace that runs on this machine, by the same account as the client: its config folder is kept from the one the
// client works for, and it leaves Claude here on its own login.

/** Its config folder: the one the owner named, else its service's, else where an install keeps it by default. */
export function meatspaceFolder(named?: string, home = homedir(), env = process.env): string | undefined {
  if (named) return named;
  const config = env.XDG_CONFIG_HOME || join(home, ".config");
  const unit = join(config, "systemd", "user", "meatspace.service");
  if (existsSync(unit)) {
    const set = readFileSync(unit, "utf8").match(/^Environment="?MEATSPACE_CONFIG=([^"\n]+)"?$/m)?.[1];
    if (set) return set;
  }
  const usual = join(config, "meatspace");
  // The socket is there from its first start, also before any setting is saved.
  return ["settings.json", "script.sock"].some((file) => existsSync(join(usual, file))) ? usual : undefined;
}
