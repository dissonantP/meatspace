import { posix } from "node:path";
import { type AgentCliId, ClientHostSettings, CommandHostSettings, MachineLevel } from "@meatspace/shared";
import { z } from "zod";
import { commandWork, type HostWork } from "../hosts/work";
import type { MachineRecords } from "../machines/work-api";
import type { AgentCli } from "./cli/cli";
import type { EnvChange } from "./holder/adapters";
import type { AgentCommand, AgentProcess } from "./holder/process";
import type { HolderInterface } from "./holder/protocol";
import type { Waiting } from "./holder-update";
import type { CommandPrefix } from "./host-exec";
import { FolderError, resolveWorkingFolder } from "./registry";

/**
 * Another machine agents can run on, in settings.json's `hosts` (see HostSettings). The hub runs
 * `command` here, and it must start the claude-agent-acp adapter on that host with its stdio as the
 * command's own, e.g. `ssh -T <host> claude-agent-acp` or `sprite exec -s <sprite> claude-agent-acp`.
 * The adapter uses that host's `claude` login and keeps its transcripts there. Commands run with
 * `prefix` are refused on a host without one.
 */
export const RemoteHostSettings = CommandHostSettings.extend({
  /** Its own sleep timeout, if it differs from the top-level `sleepAfterMinutes`. */
  sleepAfterMinutes: z.number().positive().optional(),
  /** What its agents may do. Saving a host always writes one, so only one from before there were levels has none. */
  level: MachineLevel.default("chat-only"),
});
export type RemoteHostSettings = z.infer<typeof RemoteHostSettings>;

/** One that runs the Meatspace client, reached through its `prefix` (see ../machines). */
export const MachineHostSettings = ClientHostSettings.extend({
  sleepAfterMinutes: RemoteHostSettings.shape.sleepAfterMinutes,
  /** It's kept on a Claude account of its own rather than the one this machine is on. */
  ownClaudeAccount: z.boolean().optional(),
  level: RemoteHostSettings.shape.level,
});
export type MachineHostSettings = z.infer<typeof MachineHostSettings>;

/** Any host in settings.json. */
export const AnyHostSettings = z.discriminatedUnion("client", [MachineHostSettings, RemoteHostSettings]);
export type AnyHostSettings = z.infer<typeof AnyHostSettings>;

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
  /** Where the Sites on it are, for one with a client (see ClientHostSettings). */
  sitesAddress?: string;
  /** See ClientHostSettings.maySleep. */
  maySleep?: boolean;
  wakeCommand?: readonly string[];
  sleepCommand?: readonly string[];
  /** The working folder `path` names, if it's allowed on this host (else FolderError). */
  resolveFolder(path: string): string;
  /** Overrides the sleep check's idle time for this host's sessions. */
  sleepAfterMs?: number;
};

/** A machine with a Meatspace client, as the agents need it (see ../machines). */
export type Machine = {
  connected(): boolean;
  /** Whether it was let go so that it can sleep (see Machines.asleep). */
  asleep?(): boolean;
  /** Says there's something to do there (see Machines.wake). */
  wake?(): Promise<void> | undefined;
  /** Why it isn't connected, if that's known. */
  error?(): string | undefined;
  /** What runs its agents and goes on without this server; else `spawn` starts them, for a client from before that. */
  holder?: AgentsApart | undefined;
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

/** What runs a machine's agents and goes on when this server stops, whichever machine it's on: how it's reached. */
export type AgentsApart = HolderInterface & {
  /** Resolves once what was missed while the machine was away is made up for; none if it's never away. */
  settled?(): Promise<void>;
  /** What a CLI's adapter needs besides its environment, if it's for this server to say; `packages`: see Attachment. */
  env?(cli: AgentCliId, packages: string): EnvChange | undefined;
  /** Where a newer version of it waits. */
  update?: Waiting;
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
    ...sleepAfter(sleepAfterMinutes),
  };
}

const sleepAfter = (minutes?: number) => (minutes ? { sleepAfterMs: minutes * 60_000 } : {});

/**
 * A host with a Meatspace client: `folders` are the ones its own settings allow, as it last said, and it checks each
 * folder itself.
 */
export function machineHost(
  machine: Machine,
  folders: readonly string[],
  { prefix, sitesAddress, sleepAfterMinutes, maySleep, wakeCommand, sleepCommand }: Omit<MachineHostSettings, "client">,
): Host {
  return {
    machine,
    work: machine.work,
    roots: folders,
    prefix,
    ...(sitesAddress && { sitesAddress }),
    ...(maySleep && { maySleep }),
    ...(wakeCommand && { wakeCommand }),
    ...(sleepCommand && { sleepCommand }),
    ...sleepAfter(sleepAfterMinutes),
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
