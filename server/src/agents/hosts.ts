import { posix } from "node:path";
import { type AgentCliId, HostSettings } from "@meatspace/shared";
import { z } from "zod";
import { commandWork, type HostWork } from "../hosts/work";
import type { MachineRecords } from "../machines/work-api";
import type { AgentCli } from "./cli/cli";
import type { CommandPrefix } from "./host-exec";
import type { AgentProcess } from "./process";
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
  /** Starts its agent processes, unless `machine` does. */
  command?: AgentCommand;
  /** Its Meatspace client, if it has one, which then runs its agents. */
  machine?: Machine;
  /** The folders agents there may work at or under. */
  roots: readonly string[];
  /** Its folders, files, repos, agent CLIs and terminals, if Meatspace can reach them. */
  work?: HostWork;
  /** What runs a command on it, for one that's reached that way (see RemoteHostSettings.prefix). */
  prefix?: CommandPrefix;
  /** The working folder `path` names, if it's allowed on this host (else FolderError). */
  resolveFolder(path: string): string;
  /** Overrides the sleep check's idle time for this host's sessions. */
  sleepAfterMs?: number;
};

/** A machine with a Meatspace client, as the agents need it (see ../machines). */
export type Machine = {
  connected(): boolean;
  /** Runs an agent CLI's adapter there. */
  spawn(cli: AgentCliId): AgentProcess;
  /** How Codex there is spoken to, if it has it. */
  codex?: AgentCli | undefined;
  /** `cli` as the machine lets it be used there. */
  limited?(cli: AgentCli): AgentCli;
  /** Everything Meatspace does there besides. */
  work: HostWork;
  /** What its agent CLIs keep there about sessions and their plans. */
  records: MachineRecords;
  /** Saves a file attached to a message to the space there, and returns its full path. */
  attach(spaceId: string, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<string>;
};

/** This machine: folders are checked by their real path, so symlinks and `..` can't escape the roots. */
export const localHost = (command: AgentCommand, roots: readonly string[]): Host => ({
  command,
  roots,
  work: commandWork([]),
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
    ...(prefix && { prefix, work: commandWork(prefix) }),
    resolveFolder: (path) => resolveRemoteFolder(path, roots),
    ...(sleepAfterMinutes ? { sleepAfterMs: sleepAfterMinutes * 60_000 } : {}),
  };
}

/**
 * A host with a Meatspace client: `folders` are the ones its own settings allow, as it last said, and it checks each
 * folder itself. `ssh` is how the host was set up before it had one, which it goes back to without it.
 */
export function machineHost(machine: Machine, folders: readonly string[], ssh?: RemoteHostSettings): Host {
  const { prefix, sleepAfterMs } = ssh ? remoteHost(ssh) : ({} as Partial<Host>);
  return {
    machine,
    work: machine.work,
    roots: folders,
    ...(prefix && { prefix }),
    ...(sleepAfterMs && { sleepAfterMs }),
    resolveFolder: (path) => resolveRemoteFolder(path, folders),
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
