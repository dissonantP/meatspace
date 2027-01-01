import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { defaultHcSocket } from "./terminals/herdr-core/client";

/** Server settings, read from the environment. */
export type Config = {
  host: string;
  port: number;
  /** Meatspace's persistent state: settings and auth here, the spaces model's state in `dataDir`. */
  configDir: string;
  /**
   * The spaces model's state (spaces, agent sessions and their activity logs, inboxes, subscriptions,
   * tasks, schedules), in
   * `<configDir>/data`. The item-era files of the same names beside it are left as they are and never read.
   */
  dataDir: string;
  /** Agents can only work in folders at or under this one. */
  projectsDir: string;
  /** The built web UI, served when it exists. */
  webDist: string;
  /** Claude Code's folder (`~/.claude`), whose CLAUDE.md and skills the instructions view edits. */
  claudeDir: string;
  /** herdr-core's client socket, which holds the terminals. */
  hcSocket: string;
  /** The user said where it is (MEATSPACE_HC_SOCKET). */
  hcSocketNamed: boolean;
  /** Where scripts/install-speech.sh put speech recognition, if it was run. */
  speechDir: string;
  /** When set, the only peer address served (the reverse proxy); others are dropped. */
  allowedSource?: string;
};

/** A setting from `MEATSPACE_<name>`, or from `MEATSTICK_<name>`, which a service or agent started before the rename still has. */
const setting = (env: NodeJS.ProcessEnv, name: string) => env[`MEATSPACE_${name}`] ?? env[`MEATSTICK_${name}`];

/** The settings that are this server's own, under either prefix; `MEATSPACE=1` and the like aren't among them. */
const OWN_SETTINGS = ["ADDR", "CONFIG", "PROJECTS", "CLAUDE_DIR", "HC_SOCKET", "ALLOWED_SOURCE", "SPEECH_DIR"];

/**
 * Takes this server's settings out of its environment once they're read, so the sessions, terminals
 * and commands it starts don't have them: a server one of them starts would take them as its own.
 */
export function dropOwnSettings(env: NodeJS.ProcessEnv = process.env) {
  for (const name of OWN_SETTINGS) {
    delete env[`MEATSPACE_${name}`];
    delete env[`MEATSTICK_${name}`];
  }
}

export function loadConfig(env = process.env): Config {
  const addr = setting(env, "ADDR") ?? "127.0.0.1:8095";
  const colon = addr.lastIndexOf(":");
  const port = Number(addr.slice(colon + 1));
  if (colon < 0 || !Number.isInteger(port)) throw new Error(`MEATSPACE_ADDR must be host:port, got ${addr}`);
  const configDir = resolve(setting(env, "CONFIG") ?? "config");
  return {
    host: addr.slice(0, colon),
    port,
    configDir,
    dataDir: join(configDir, "data"),
    projectsDir: resolve(setting(env, "PROJECTS") ?? join(homedir(), "Projects")),
    // Right from both server/src (dev, tsx) and server/dist (the bundle), which sit at the same depth.
    webDist: resolve(import.meta.dirname, "../../web/dist"),
    claudeDir: resolve(setting(env, "CLAUDE_DIR") ?? join(homedir(), ".claude")),
    hcSocketNamed: setting(env, "HC_SOCKET") !== undefined,
    hcSocket: setting(env, "HC_SOCKET") ?? defaultHcSocket(env, process.getuid?.() ?? 0),
    speechDir: resolve(setting(env, "SPEECH_DIR") ?? join(homedir(), ".local/share/meatspace/speech")),
    ...(setting(env, "ALLOWED_SOURCE") ? { allowedSource: setting(env, "ALLOWED_SOURCE") } : {}),
  };
}
