import type { AgentSession, TrackerBoard, TrackerCard } from "@meatspace/shared";
import { originOf } from "../agents/off-machine";
import { saidElsewhere } from "../chain/origin";
import type { MachineLevels } from "../machines/levels";
import type { StandingOptions } from "./standing";
import type { StoredRequest } from "./store";
import type { Tracker } from "./tracker";

/** A task's title, for an agent that isn't given it. */
export const WITHHELD = "(written on another machine; the user can see it)";

/**
 * Neither machine trusts the other, unless it has full access: an agent isn't given what one on another machine wrote,
 * or one on its own that may do less than it. `host` is who reads, as originOf names it, and so is the request's.
 */
export const titleFor = (
  tracker: Pick<Tracker, "lapsed">,
  levels: MachineLevels,
  host: string | undefined,
  r: StoredRequest,
  reader?: string,
) =>
  !tracker.lapsed(r, reader) &&
  (r.byUser || levels.sameSide(host, r.host) || (levels.trustedFrom(host) && levels.trustedFrom(r.host)))
    ? r.title
    : undefined;

/** Whether the words are those of one whose agents aren't heard, and not as good as the reader's (`host`) own. */
export const unheardElsewhere = (levels: MachineLevels, host: string | undefined, from: string | undefined) =>
  from !== undefined && !levels.sameSide(host, from) && !levels.heardFrom(from);

/** The board as an agent is told it: without the titles it isn't given, and what agents that aren't heard ask or call their work. */
export function toldBoard(
  { tracker, agents, schedules, inbox }: Pick<StandingOptions, "tracker" | "agents" | "schedules" | "inbox">,
  levels: MachineLevels,
  caller: AgentSession | undefined,
  { older, ...lists }: TrackerBoard,
): TrackerBoard {
  const host = originOf(caller);
  const heard = (space: string) => levels.heard(agents.ofSpace(space));
  const titles = new Map(tracker.requests.map((r) => [r.id, titleFor(tracker, levels, host, r, caller?.spaceId)]));
  const given = new Set(titles.values());
  // What a schedule or a waiting message of a machine that isn't heard says, e.g. in its own space's queue.
  const unheard = (from?: string) => unheardElsewhere(levels, host, from);
  const schedulesHidden = new Set(schedules?.list().flatMap((t) => (unheard(t.fromHost) ? [t.id] : [])));
  const saidAt = (e: ReturnType<typeof inbox.get>) => e && saidElsewhere(e);
  const withheld = ({ schedule, message }: TrackerCard) =>
    (schedule !== undefined && schedulesHidden.has(schedule)) ||
    (message !== undefined && unheard(saidAt(inbox.get(message.id))));
  const told = ({ title, ask, starts, subtasks, ...card }: TrackerCard): TrackerCard => {
    const hide = withheld(card);
    const own = card.id ? (titles.get(card.id) ?? WITHHELD) : card.message || heard(card.space.id) ? title : undefined;
    const said = hide ? WITHHELD : own;
    const { message, ...rest } = card;
    return {
      ...rest,
      ...(message && !hide && { message }),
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
