import type { AgentSession, SpaceStatus } from "@meatspace/shared";
import { agentName, isRemote } from "../agents/off-machine";
import type { MachineLevels } from "./levels";

/**
 * A session as another agent is told of it. One on another machine goes by that machine's name, never by its
 * peer-chosen title, and one that isn't heard (see MachineLevels) comes without anything else in its own words.
 */
export function toldSession(levels: MachineLevels, session: AgentSession): AgentSession {
  if (!isRemote(session)) return session;
  const { waiting, crash, error, backgroundWork, handover, modes, model, effort, ...facts } = session;
  return { ...(levels.heard(session) ? session : facts), title: agentName(session) };
}

/** How a space stands as an agent is told it: without what its agent asks, or crashed with, if that isn't heard. */
export function toldStatus<T extends SpaceStatus>(
  levels: MachineLevels,
  agent: AgentSession | undefined,
  status: T,
): T {
  if (levels.heard(agent)) return status;
  const { waiting, waitingSince, crash, ...facts } = status;
  return facts as T;
}
