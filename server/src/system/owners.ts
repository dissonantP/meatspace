import type { AgentSession, Terminal } from "@meatspace/shared";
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

/**
 * Owners for the task manager: this server, each terminal's shell (named after its space and
 * itself), and each agent's Claude process (named after its space).
 */
export function meatspaceOwners({
  serverPids,
  terminals,
  sessions,
  spaceName,
}: {
  /** This server's, and that of what runs its agents. */
  serverPids: readonly (number | undefined)[];
  terminals: readonly Terminal[];
  sessions: readonly AgentSession[];
  spaceName: (id: string) => string | undefined;
}): Owners {
  const terminalsByPid = new Map(terminals.flatMap((t) => (t.pid ? [[t.pid, t] as const] : [])));
  const sessionsById = new Map(sessions.map((s) => [s.id, s]));
  return (p: Proc): Owner | undefined => {
    if (serverPids.includes(p.pid)) return { kind: "server", name: "Meatspace" };
    const terminal = terminalsByPid.get(p.pid);
    if (terminal) {
      const own = terminal.name || terminal.foreground || "terminal";
      const space = spaceName(terminal.spaceId);
      return { kind: "terminal", name: space ? `${space} · ${own}` : own, spaceId: terminal.spaceId };
    }
    const id = claudeSessionOf(p.args);
    const session = id ? sessionsById.get(id) : undefined;
    if (!session) return undefined;
    const space = session.spaceId && spaceName(session.spaceId);
    return space
      ? { kind: "agent", name: space, spaceId: session.spaceId }
      : { kind: "agent", name: session.title || "Agent" };
  };
}
