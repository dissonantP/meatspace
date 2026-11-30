import { posix } from "node:path";
import { HostSettings } from "@meatspace/shared";
import { z } from "zod";
import type { CommandPrefix } from "./host-exec";
import { FolderError, resolveWorkingFolder } from "./registry";
import type { AgentCommand } from "./runtime";

/**
 * Another machine agents can run on, in settings.json's `hosts` (see HostSettings). The hub runs
 * `command` here, and it must start the claude-agent-acp adapter on that host with its stdio as the
 * command's own, e.g. `ssh -T <host> claude-agent-acp` or `sprite exec -s <sprite> claude-agent-acp`.
 * The adapter uses that host's `claude` login and keeps its transcripts there. Commands run with
 * `prefix` are refused on a host without one.
 */
export const RemoteHostSettings = HostSettings.extend({
  /** Its own sleep timeout, if it differs from the top-level `sleepAfterMinutes`. */
  sleepAfterMinutes: z.number().positive().optional(),
});
export type RemoteHostSettings = z.infer<typeof RemoteHostSettings>;

/** A host as the agent manager uses it: how to start its adapter, and where its agents may work. */
export type Host = {
  command: AgentCommand;
  /** The folders agents there may work at or under. */
  roots: readonly string[];
  /** What runs a command on it, if anything can (see RemoteHostSettings.prefix); none for this machine. */
  prefix?: CommandPrefix;
  /** The working folder `path` names, if it's allowed on this host (else FolderError). */
  resolveFolder(path: string): string;
  /** Overrides the sleep check's idle time for this host's sessions. */
  sleepAfterMs?: number;
};

/** This machine: folders are checked by their real path, so symlinks and `..` can't escape the roots. */
export const localHost = (command: AgentCommand, roots: readonly string[]): Host => ({
  command,
  roots,
  prefix: [],
  resolveFolder: (path) => resolveWorkingFolder(path, roots),
});

/**
 * A remote host. Its files can't be seen from here, so a folder is checked by its normalized path
 * only (no `..` out of a root); the agent fails to start if the folder doesn't exist there. The
 * folder only ever travels inside ACP, never through a shell.
 */
export function remoteHost({
  command: [command, ...args],
  prefix,
  roots,
  sleepAfterMinutes,
}: RemoteHostSettings): Host {
  return {
    command: { command, args },
    roots,
    ...(prefix ? { prefix } : {}),
    resolveFolder: (path) => resolveRemoteFolder(path, roots),
    ...(sleepAfterMinutes ? { sleepAfterMs: sleepAfterMinutes * 60_000 } : {}),
  };
}

export function resolveRemoteFolder(path: string, roots: readonly string[]): string {
  if (!posix.isAbsolute(path)) throw new FolderError(`not an absolute path: ${path}`);
  const folder = posix.normalize(path).replace(/(.)\/$/, "$1");
  const inside = roots.some((root) => {
    const rel = posix.relative(posix.normalize(root), folder);
    return rel !== ".." && !rel.startsWith("../") && !posix.isAbsolute(rel);
  });
  if (!inside) throw new FolderError(`${path} is not under an allowed folder (${roots.join(", ")})`);
  return folder;
}
