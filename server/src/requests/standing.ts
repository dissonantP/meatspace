import { RequestStatus, type TaskView, type TrackerAsk, type TrackerCard, type TrackerStart } from "@meatspace/shared";
import type { AgentManager } from "../agents/manager";
import type { InboxStore } from "../chain/inbox";
import { isOneTime } from "../schedule/cron";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceStore } from "../spaces/store";
import type { StoredRequest } from "./store";
import { askKey, type Tracker } from "./tracker";

export type StandingOptions = {
  tracker: Tracker;
  spaces: SpaceStore;
  spaceAgents: SpaceAgents;
  agents: AgentManager;
  inbox: InboxStore;
  /** The schedules; left out by tests that don't use them. */
  schedules?: { list(): TaskView[] } | undefined;
  /** Until when a space's agent isn't started because its plan's limit is used up, as last read (see TaskStarter). */
  limitedUntil?: ((spaceId: string) => string | undefined) | undefined;
  /** The user's name for a link, while there is that link. */
  linkName?: ((link: string) => string | undefined) | undefined;
};

const MINUTE = 60_000;
/** Background work that isn't an agent's counts as going on for this long after the turn: it may be a server left on. */
const BACKGROUND_MS = 60 * MINUTE;
/** After a turn the user started, their agent isn't started on something else for this long: they may be writing. */
const USER_MS = 15 * MINUTE;
/** What's just been made, handed over or ended may still be going on somewhere: it isn't started that soon. */
const SETTLE_MS = MINUTE;
/** What was last worked on longer ago than this starts one after another. */
const OLD_MS = 24 * 60 * MINUTE;

/** Something waits for the user: `space` is where. */
export type Block = { key: string; space: string; request?: string; ask: TrackerAsk; since?: string; aside: boolean };

/** How something stands, without what's under it. */
export type Standing = Pick<TrackerCard, "status" | "ask" | "since" | "starts" | "opens">;

/** What's left of a request nothing goes on with: it waits for the user, or it starts, which it can now if `ready`. */
type Left = { block: Block } | { starts: TrackerStart; ready: boolean };

const pressing = (s: { status: RequestStatus }) => RequestStatus.options.indexOf(s.status);
export const mostPressing = <T extends { status: RequestStatus }>(all: T[]) =>
  all.reduce<T | undefined>((most, s) => (most && pressing(most) <= pressing(s) ? most : s), undefined);

/** Every space, with what its agent is on and does now. */
const spacesNow = ({ tracker, spaces, spaceAgents }: StandingOptions) =>
  spaces.list().map(({ id }) => {
    const state = spaceAgents.stateOf(id);
    const working = state.state === "working" || state.state === "restarting" || !!state.backgroundSubagents;
    const work = tracker.workOf(id);
    const inBackground = !!state.backgroundTasks && isWithin(work.endedAt, BACKGROUND_MS);
    return { id, ...work, state, working, atWork: working || inBackground };
  });
export type SpaceNow = ReturnType<typeof spacesNow>[number];

const isWithin = (at: string | undefined, ms: number) => !!at && Date.parse(at) + ms > Date.now();

/** When a request was last worked on, or opened. */
export const touchedAt = (r: StoredRequest) => [r.workedAt, r.openedAt, r.createdAt].reduce(latest) as string;
const latest = (a = "", b = "") => (a > b ? a : b);
export const isOld = (r: StoredRequest) => !isWithin(touchedAt(r), OLD_MS);

const blockOf = (
  s: { id: string; aside: string[] },
  ask: TrackerAsk,
  since: string | undefined,
  request: string | undefined,
  key = askKey(s.id, ask.kind, since),
): Block => ({
  key,
  space: s.id,
  ask,
  aside: s.aside.includes(key),
  ...(request && { request }),
  ...(since && { since }),
});

const blockedKey = (space: string, at = "", request: string) => askKey(space, "asked", `${at} ${request}`);

/** What a space waits for the user for. What stops its agent outright goes first. */
function blocksOf({ agents, tracker }: StandingOptions, s: SpaceNow): Block[] {
  const { state, loginRequired, crash } = s.state;
  const waiting = state === "blocked" ? agents.ofSpace(s.id)?.waiting : undefined;
  return [
    ...(state === "crashed" ? [blockOf(s, { kind: "crash" }, crash?.at ?? s.endedAt, s.request)] : []),
    ...(waiting ? [blockOf(s, { kind: waiting.kind, text: waiting.text }, waiting.since, s.request)] : []),
    ...(state === "blocked" && !waiting && loginRequired ? [blockOf(s, { kind: "login" }, s.endedAt, s.request)] : []),
    ...(s.needs
      ? [
          blockOf(
            s,
            s.needs.ask,
            s.needs.at,
            s.needs.request,
            // The key it has once the flag is off, so that what's put aside stays so.
            tracker.blockedIn(s.id).some((r) => r.id === s.needs?.request)
              ? blockedKey(s.id, s.needs.at, s.needs.request as string)
              : undefined,
          ),
        ]
      : []),
  ];
}

/** How the things that wait for the user stand: blocked, or put aside if they all are. */
function waitingFor(blocks: Block[]): Standing[] {
  const first = blocks.find((b) => !b.aside) ?? blocks[0];
  if (!first) return [];
  return [
    {
      status: first.aside ? "sleeping" : "blocked",
      ask: first.ask,
      opens: first.space,
      ...(first.since && { since: first.since }),
    },
  ];
}

/** What the user can put aside of a card that's blocked, or bring back of one that isn't, however else that stands. */
export const asksOf = (status: RequestStatus, blocks: Block[]) =>
  blocks.filter((b) => b.aside === (status !== "blocked")).map((b) => b.key);

/** When the turn a space is in began. One its agent started by itself, after its last one ended, has no start to count from. */
const turnSince = (s: SpaceNow) =>
  s.startedAt && (s.state.state === "idle" || s.startedAt > (s.endedAt ?? "")) ? s.startedAt : undefined;

/**
 * How the spaces and the user's requests stand now, for the board and for what starts the requests that are left
 * (TaskStarter): what the board calls queued is exactly what that starts, or what starts otherwise.
 */
export function standingsNow(o: StandingOptions) {
  const { tracker, agents, inbox } = o;
  const now = spacesNow(o);
  // A space that's being or was handed over asks for nothing here.
  const blocks = now.flatMap((s) => (o.spaces.held(s.id) ? [] : blocksOf(o, s)));
  const limited = new Map(agents.limitCutOffs().map((c) => [c.id, c.notBefore]));
  // A briefing only goes along with the agent's next prompt.
  const waiting = now.flatMap(({ id, state }) =>
    (state.agentId ? inbox.waiting(state.agentId) : []).flatMap((entry) =>
      entry.kind === "briefing" ? [] : [{ entry, space: id }],
    ),
  );
  /** Requests with something waiting in a space's inbox. */
  const queued = waiting.flatMap(({ entry, space }) => {
    const request = entry.request && tracker.landing(space, entry.request);
    return request ? [{ request, space, since: entry.createdAt }] : [];
  });
  const oneTime = (o.schedules?.list() ?? [])
    .filter((t) => t.enabled && !t.orphaned && t.nextRun && isOneTime(t.schedule))
    .map((t) => ({ ...t, request: t.request && tracker.landing(t.spaceId, t.request) }));

  /**
   * Blocked tasks whose space isn't flagged for them: they wait all the same, though not while an agent works on them.
   * They don't keep their space's other tasks from starting, as `blocks` do.
   */
  const unflagged = now.flatMap((s) =>
    tracker
      .blockedIn(s.id)
      .filter((r) => !blocks.some((b) => b.space === s.id && b.request === r.id))
      .filter((r) => !now.some((other) => other.working && other.on === r.id))
      .map((r) => blockOf(s, { kind: "asked", text: r.what }, r.at, r.id, blockedKey(s.id, r.at, r.id))),
  );

  /** How the spaces on something, and what waits for the user in it, make it stand; nothing if none of that is going on. */
  const standings = (on: SpaceNow[], asked: Block[], isWorking = (s: SpaceNow) => s.working): Standing[] => {
    const running = on.filter(isWorking);
    const since = running.flatMap((s) => turnSince(s) ?? []).sort()[0];
    const cutOff = on.find((s) => limited.has(s.state.agentId ?? ""));
    const reset = limited.get(cutOff?.state.agentId ?? "");
    return [
      ...waitingFor(asked),
      ...(running[0] ? [{ status: "running" as const, opens: running[0].id, ...(since && { since }) }] : []),
      ...(cutOff
        ? [
            {
              status: "queued" as const,
              opens: cutOff.id,
              starts: { on: "limit_reset" as const, ...(reset && { at: reset }) },
            },
          ]
        : []),
    ];
  };

  /** All that goes on for a request itself, or for a part of it that's finished already. */
  const goingOn = (r: StoredRequest): Standing[] => {
    const on = now.filter((s) => s.on === r.id || (s.atWork && tracker.upFrom(s.on).some((up) => up.id === r.id)));
    const going = standings(
      on,
      [...blocks, ...unflagged].filter((b) => b.request === r.id),
      (s) => s.atWork,
    );
    const message = queued.find((q) => q.request === r.id);
    if (message)
      going.push({ status: "queued", opens: message.space, since: message.since, starts: { on: "agent_free" } });
    const scheduled = oneTime.find((t) => t.request === r.id);
    if (scheduled?.nextRun)
      going.push({ status: "queued", opens: scheduled.spaceId, starts: { on: "time", at: scheduled.nextRun } });
    for (const s of on) {
      const wakes = s.state.agentId && agents.wakesAt(s.state.agentId);
      if (wakes)
        going.push({ status: "queued", opens: s.id, starts: { on: "time", at: new Date(wakes).toISOString() } });
    }
    return going;
  };

  /** What starts an agent on something it left, and whether it can now. */
  const startOf = (r: StoredRequest, home: SpaceNow): Extract<Left, { starts: unknown }> => {
    const { state, agentId = "" } = home.state;
    const no = (on: TrackerStart["on"], at?: string) => ({ starts: { on, ...(at && { at }) }, ready: false });
    if (home.state.offlineHost) return no("machine_back");
    if (state === "blocked" || state === "crashed" || blocks.some((b) => b.space === home.id && !b.aside))
      return no("asks_answered");
    const reset = limited.get(agentId) ?? o.limitedUntil?.(home.id);
    if (reset || limited.has(agentId)) return no("limit_reset", reset);
    if (!home.atWork && home.byUser && home.endedAt && isWithin(home.endedAt, USER_MS))
      return no("time", new Date(Date.parse(home.endedAt) + USER_MS).toISOString());
    const isBusy =
      home.atWork ||
      home.judging ||
      !!agents.wakesAt(agentId) ||
      waiting.some((w) => w.space === home.id) ||
      isWithin(home.endedAt, SETTLE_MS) ||
      isWithin(touchedAt(r), SETTLE_MS);
    return { starts: { on: isOld(r) ? "in_turn" : "agent_free" }, ready: !isBusy };
  };

  /** How an unfinished request with nothing going on, and with no unfinished part, goes on; undefined for any other. */
  const leftOf = (r: StoredRequest, going?: Standing[]): Left | undefined => {
    if (
      r.doneAt ||
      r.handed ||
      (going ?? goingOn(r)).length ||
      tracker.requests.some((p) => p.parent === r.id && !p.doneAt)
    )
      return undefined;
    const home = now.find((s) => s.id === r.home);
    const forUser = (ask: TrackerAsk, since: string) => ({
      block: blockOf(home ?? { id: r.home, aside: [] }, ask, since, r.id, askKey(r.home, ask.kind, `${since} ${r.id}`)),
    });
    const said = r.said ? { text: r.said } : {};
    const stopped = r.stopped ?? home?.stopped;
    if (stopped) return forUser({ kind: "stopped" }, stopped);
    const awaited = r.waits && tracker.requests.find((other) => other.id === r.waits);
    if (awaited) return { starts: { on: "task_done", task: awaited.title }, ready: false };
    // Its turn may be about to begin.
    const wasStarted = r.startedAt && ((r.workedAt ?? "") >= r.startedAt || !isWithin(r.startedAt, SETTLE_MS));
    if (!home || wasStarted) return forUser({ kind: "left", ...said }, r.workedAt ?? r.startedAt ?? r.createdAt);
    if (r.startedAt) return { starts: { on: "agent_free" }, ready: false };
    const lapsed = tracker.lapsed(r);
    if (lapsed) return forUser({ kind: "lapsed", text: lapsed }, r.createdAt);
    if (!home.state.agentId && !r.wanted && !isWithin(r.createdAt, SETTLE_MS))
      return forUser({ kind: "not_started" }, r.createdAt);
    return startOf(r, home);
  };
  const leftBlocks = tracker.requests.flatMap((r) => {
    const left = leftOf(r);
    return left && "block" in left ? [left.block] : [];
  });
  const all = [...blocks, ...unflagged, ...leftBlocks];

  return {
    now,
    waiting,
    queued,
    oneTime,
    /** What waits for the user in a request, in any space. */
    blocksOn: (r: StoredRequest) => all.filter((b) => b.request === r.id),
    /** What a space waits for them for that's about no request. */
    blocksOfNone: (space: string) => blocks.filter((b) => b.space === space && !b.request),
    /** By the keys it's put aside by: all that waits for them, by space. */
    asks: new Map(now.map((s) => [s.id, all.filter((b) => b.space === s.id).map((b) => b.key)] as const)),
    standings,
    leftOf,
    /** How a request itself stands; undefined if only its unfinished parts say so. */
    ownStanding: (r: StoredRequest): Standing | undefined => {
      if (r.doneAt) return { status: "done" };
      // As last heard; with the link gone, nothing more will be.
      if (r.handed)
        return { status: o.linkName?.(r.handed.link) === undefined ? "sleeping" : (r.handed.status ?? "queued") };
      const going = goingOn(r);
      const left = leftOf(r, going);
      if (!left) return mostPressing(going);
      if ("block" in left) return waitingFor([left.block])[0];
      return { status: "queued", starts: left.starts, since: touchedAt(r) };
    },
  };
}

/** What each space waits for the user for now, by the keys it's put aside by. */
export const asksNow = (o: StandingOptions) => standingsNow(o).asks;
