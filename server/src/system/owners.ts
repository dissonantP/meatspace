import type { Terminal } from "@meatspace/shared";
import type { Owner, Owners } from "./load";
import type { Proc } from "./procs";

/** The Claude session a Claude process runs, from its `--session-id` or `--resume` argument. */
export function claudeSessionOf(args: readonly string[]): string | undefined {
  for (const [i, arg] of args.entries()) {
    const [flag, value] = arg.split("=", 2);
    if (flag === "--session-id" || flag === "--resume") return value ?? args[i + 1];
  }
  return undefined;
}

/** What Meatspace runs on a machine, as that machine knows it: no more than its client does. */
export type Running = {
  /** Meatspace's own there: the server or the client, and what runs its agents. */
  pids: readonly (number | undefined)[];
  terminals: readonly (Partial<Terminal> & Pick<Terminal, "spaceId">)[];
  sessionIds: readonly string[];
};

/**
 * Owners for the task manager: Meatspace itself, each terminal's shell (by its own name) and each agent's Claude
 * process (by its session's id). The server puts its names on them (../machines/system.ts).
 */
export function meatspaceOwners({ pids, terminals, sessionIds }: Running): Owners {
  const terminalsByPid = new Map(terminals.flatMap((t) => (t.pid ? [[t.pid, t] as const] : [])));
  const sessions = new Set(sessionIds);
  return (p: Proc): Owner | undefined => {
    if (pids.includes(p.pid)) return { kind: "server", name: "Meatspace" };
    const terminal = terminalsByPid.get(p.pid);
    if (terminal) {
      const name = terminal.name || terminal.foreground || "terminal";
      return { kind: "terminal", name, spaceId: terminal.spaceId };
    }
    const id = claudeSessionOf(p.args);
    return id && sessions.has(id) ? { kind: "agent", name: id } : undefined;
  };
}
