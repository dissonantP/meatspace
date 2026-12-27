import type { AgentSession, TrackerBoard, TrackerCard } from "@meatspace/shared";
import { remoteHostOf } from "../agents/off-machine";
import type { MachineLevels } from "../machines/levels";
import type { StandingOptions } from "./standing";
import type { StoredRequest } from "./store";

/** A task's title, for an agent that isn't given it. */
export const WITHHELD = "(written on another machine; the user can see it)";

/** Neither machine trusts the other, unless it has full access: an agent isn't given what one on another machine wrote. */
export const titleFor = (
  levels: MachineLevels,
  host: string | undefined,
  r: Pick<StoredRequest, "byUser" | "host" | "title">,
) => (r.byUser || r.host === host || (levels.trustedFrom(host) && levels.trustedFrom(r.host)) ? r.title : undefined);

/** The board as an agent is told it: without the titles it isn't given, and what agents that aren't heard ask or call their work. */
export function toldBoard(
  { tracker, agents }: Pick<StandingOptions, "tracker" | "agents">,
  levels: MachineLevels,
  caller: AgentSession | undefined,
  { older, ...lists }: TrackerBoard,
): TrackerBoard {
  const host = caller && remoteHostOf(caller);
  const heard = (space: string) => levels.heard(agents.ofSpace(space));
  const titles = new Map(tracker.requests.map((r) => [r.id, titleFor(levels, host, r)]));
  const given = new Set(titles.values());
  const told = ({ title, ask, starts, subtasks, ...card }: TrackerCard): TrackerCard => {
    const said = card.id ? (titles.get(card.id) ?? WITHHELD) : card.message || heard(card.space.id) ? title : undefined;
    return {
      ...card,
      ...(said !== undefined && { title: said }),
      ...(ask && { ask: heard(card.opens ?? card.space.id) ? ask : { ...ask, text: undefined } }),
      ...(starts && { starts: { ...starts, ...(starts.task && !given.has(starts.task) && { task: WITHHELD }) } }),
      ...(subtasks && { subtasks: subtasks.map(told) }),
    };
  };
  const { blocked, running, queued, sleeping, done } = lists;
  return {
    blocked: blocked.map(told),
    running: running.map(told),
    queued: queued.map(told),
    sleeping: sleeping.map(told),
    done: done.map(told),
    older,
  };
}
