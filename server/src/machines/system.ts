import type { AgentSession, Program } from "@meatspace/shared";
import { hostOf, isMeatspaceHost } from "../agents/off-machine";
import type { HostWork } from "../hosts/work";
import type { System } from "../system/routes";
import { AnswerError, DisconnectedError, plain } from "./link";

type Space = { name: string; host?: string | undefined };

/** Each machine's load, asked of its host, with its programs matched to the spaces here. */
export const systemReading =
  ({
    work,
    needsUpdate,
    asleep = () => false,
    sessions,
    space,
  }: {
    /** What's done on the host; undefined if there's no such host. */
    work: (host: string) => Pick<HostWork, "load"> | undefined;
    /** The host's client is too old to be connected to at all. */
    needsUpdate: (host: string) => boolean;
    /** The host is a machine that was let go so that it can sleep, which a poll mustn't end. */
    asleep?: (host: string) => boolean;
    sessions: () => readonly AgentSession[];
    space: (id: string) => Space | undefined;
  }): System =>
  async (host, programs) => {
    if (asleep(host)) return { unavailable: "asleep" };
    const on = work(host);
    if (!on?.load) return { unavailable: "no-client" };
    try {
      const load = await on.load(programs);
      return { ...load, ...(load.programs && { programs: load.programs.map((p) => named(p, host, sessions, space)) }) };
    } catch (e) {
      // A client from before this was asked doesn't know the request.
      if (needsUpdate(host) || (e instanceof AnswerError && e.status === 404)) return { unavailable: "old-client" };
      if (e instanceof DisconnectedError) return { unavailable: "offline" };
      console.error(`${host}'s load:`, e instanceof Error ? plain(e.message).slice(0, 500) : e);
      return { unavailable: "failed" };
    }
  };

/**
 * A program of the machine's, under the names Meatspace has for what's there. Another machine may be hacked: a space is
 * only one that's on it, and an agent only a session of its own. What Meatspace's own machine says is taken as it is,
 * as what runs there for a host reached by a command (its terminals' `ssh`, say) is that host's spaces'.
 */
function named(
  { spaceId, ...program }: Program,
  host: string,
  sessions: () => readonly AgentSession[],
  space: (id: string) => Space | undefined,
): Program {
  const spaceHere = (id: string | undefined) => {
    const found = id ? space(id) : undefined;
    return found && (isMeatspaceHost(host) || hostOf(found) === host)
      ? { id: id as string, name: found.name }
      : undefined;
  };
  const own = plain(program.name.slice(0, 200));
  if (program.kind === "server") return { ...program, name: isMeatspaceHost(host) ? "Meatspace" : "Meatspace client" };
  if (program.kind === "other") return { ...program, name: own };
  if (program.kind === "terminal") {
    const at = spaceHere(spaceId);
    return { ...program, name: at ? `${at.name} · ${own}` : own, ...(at && { spaceId: at.id }) };
  }
  const session = sessions().find((s) => s.id === program.name && (isMeatspaceHost(host) || hostOf(s) === host));
  const at = spaceHere(session?.spaceId);
  return { ...program, name: at?.name ?? (session?.title || "Agent"), ...(at && { spaceId: at.id }) };
}
