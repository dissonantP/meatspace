import {
  type InboxEntry,
  RequestStatus,
  type TaskView,
  type TrackerAsk,
  type TrackerBoard,
  type TrackerCard,
} from "@meatspace/shared";
import type { AgentManager } from "../agents/manager";
import type { InboxStore } from "../chain/inbox";
import { isOneTime } from "../schedule/cron";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceStore } from "../spaces/store";
import { clip, oneLine, type StoredRequest } from "./store";
import { askKey, type Tracker } from "./tracker";

export type BoardOptions = {
  tracker: Tracker;
  spaces: SpaceStore;
  spaceAgents: SpaceAgents;
  agents: AgentManager;
  inbox: InboxStore;
  /** The schedules; left out by tests that don't use them. */
  schedules?: { list(): TaskView[] } | undefined;
};

/** How long a finished request stays on the board without asking for older ones. */
const DONE_MS = 24 * 3600_000;

/** Something a space waits for the user for. */
type Block = { key: string; space: string; request?: string; ask: TrackerAsk; since?: string; aside: boolean };

/** How something stands, without what's under it. */
type Standing = Pick<TrackerCard, "status" | "ask" | "since" | "starts" | "opens" | "elsewhere">;

const byTime = (key: (c: TrackerCard) => string | undefined) => (a: TrackerCard, b: TrackerCard) =>
  (key(a) ?? "").localeCompare(key(b) ?? "");
const pressing = (s: { status: RequestStatus }) => RequestStatus.options.indexOf(s.status);
const mostPressing = <T extends { status: RequestStatus }>(all: T[]) =>
  all.reduce<T | undefined>((most, s) => (most && pressing(most) <= pressing(s) ? most : s), undefined);

/** Every space, with what its agent is on and does now. */
const spacesNow = ({ tracker, spaces, spaceAgents }: BoardOptions) =>
  spaces.list().map(({ id }) => {
    const state = spaceAgents.stateOf(id);
    const working = state.state === "working" || state.state === "restarting" || !!state.backgroundSubagents;
    return { id, ...tracker.workOf(id), state, working };
  });
type SpaceNow = ReturnType<typeof spacesNow>[number];

/** What a space waits for the user for. What stops its agent outright goes first. */
function blocksOf({ agents }: BoardOptions, s: SpaceNow): Block[] {
  const block = (ask: TrackerAsk, since: string | undefined, request: string | undefined): Block => {
    const key = askKey(s.id, ask.kind, since);
    return {
      key,
      space: s.id,
      ask,
      aside: s.aside.includes(key),
      ...(request && { request }),
      ...(since && { since }),
    };
  };
  const { state, loginRequired, crash } = s.state;
  const waiting = state === "blocked" ? agents.ofSpace(s.id)?.waiting : undefined;
  return [
    ...(state === "crashed" ? [block({ kind: "crash" }, crash?.at ?? s.endedAt, s.request)] : []),
    ...(waiting ? [block({ kind: waiting.kind, text: waiting.text }, waiting.since, s.request)] : []),
    ...(state === "blocked" && !waiting && loginRequired ? [block({ kind: "login" }, s.endedAt, s.request)] : []),
    ...(s.needs ? [block(s.needs.ask, s.needs.at, s.needs.request)] : []),
  ];
}

/** What each space waits for the user for now, by the keys it's put aside by. */
export const asksNow = (o: BoardOptions) =>
  new Map(spacesNow(o).map((s) => [s.id, blocksOf(o, s).map((b) => b.key)] as const));

/** How the things that wait for the user stand: blocked, or put aside if they all are. */
function waitingFor(blocks: Block[]): Standing[] {
  const shown = blocks.some((b) => !b.aside) ? blocks.filter((b) => !b.aside) : blocks;
  const [first] = shown;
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
const asksOf = (status: RequestStatus, blocks: Block[]) =>
  blocks.filter((b) => b.aside === (status !== "blocked")).map((b) => b.key);

/** When the turn a space is in began. One its agent started by itself, after its last one ended, has no start to count from. */
const turnSince = (s: SpaceNow) =>
  s.startedAt && (s.state.backgroundSubagents || s.startedAt > (s.endedAt ?? "")) ? s.startedAt : undefined;

/** The user's requests by how they stand now, across all spaces or for one (`space`), with every finished one if `older`. */
export function boardOf(
  o: BoardOptions,
  { space, older = false }: { space?: string; older?: boolean } = {},
): TrackerBoard {
  const { tracker, spaces, agents, inbox } = o;
  const now = spacesNow(o);
  const blocks = now.flatMap((s) => blocksOf(o, s));
  const limited = new Map(agents.limitCutOffs().map((c) => [c.id, c.notBefore]));
  const waiting = now.flatMap(({ id, state }) =>
    state.agentId ? inbox.waiting(state.agentId).map((entry) => ({ entry, space: id })) : [],
  );
  /** Requests with something waiting in a space's inbox. */
  const queued = waiting.flatMap(({ entry, space }) => {
    const request = entry.request && tracker.landing(space, entry.request);
    return request ? [{ request, space, since: entry.createdAt }] : [];
  });
  const oneTime = (o.schedules?.list() ?? [])
    .filter((t) => t.enabled && !t.orphaned && t.nextRun && isOneTime(t.schedule))
    .map((t) => ({ ...t, request: t.request && tracker.landing(t.spaceId, t.request) }));

  const spaceOf = (id: string): TrackerCard["space"] => {
    const { name, settings } = spaces.get(id);
    return { id, name, ...(settings.color && { color: settings.color }) };
  };
  const homeOf = (r: StoredRequest): TrackerCard["space"] =>
    spaces.has(r.home)
      ? spaceOf(r.home)
      : { id: r.home, name: r.homeName, ...(r.homeColor && { color: r.homeColor }), gone: true };

  /** How the spaces on something, and what waits for the user in it, make it stand; nothing if none of that is going on. */
  const standings = (on: SpaceNow[], asked: Block[]): Standing[] => {
    const running = on.filter((s) => s.working);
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

  const blocksFor = (r: StoredRequest) => blocks.filter((b) => b.request === r.id);
  const ownStanding = (r: StoredRequest): Standing => {
    if (r.doneAt) return { status: "done" };
    const on = now.filter((s) => s.request === r.id);
    const message = queued.find((q) => q.request === r.id);
    const scheduled = oneTime.find((t) => t.request === r.id);
    const elsewhere = now.some((s) => s.id === r.home && s.working && s.request !== r.id);
    const going = standings(on, blocksFor(r));
    if (message)
      going.push({ status: "queued", opens: message.space, since: message.since, starts: { on: "agent_free" } });
    if (scheduled?.nextRun)
      going.push({ status: "queued", opens: scheduled.spaceId, starts: { on: "time", at: scheduled.nextRun } });
    return (
      mostPressing(going) ?? {
        status: "open",
        since: r.workedAt ?? r.createdAt,
        ...(elsewhere && { elsewhere }),
      }
    );
  };

  /** A finished one only has its finished parts: what's still open of it is listed by itself. */
  const cardOf = (r: StoredRequest, listed = true): TrackerCard => {
    const parts = tracker.requests.filter((p) => p.parent === r.id && (!listed || !r.doneAt || p.doneAt));
    const subtasks = parts.map((p) => cardOf(p, listed && !!r.doneAt));
    const own = ownStanding(r);
    const { opens, ...standing } =
      listed && r.doneAt
        ? own
        : (mostPressing([own, ...subtasks.map((c) => ({ ...c, opens: c.opens ?? c.space.id }))]) ?? own);
    const { status } = standing;
    const asks = [
      ...(r.doneAt ? [] : asksOf(status, blocksFor(r))),
      ...subtasks.filter((c) => (c.status === "blocked") === (status === "blocked")).flatMap((c) => c.asks ?? []),
    ];
    const working = now.filter((s) => s.working && s.request && tracker.upFrom(s.request).some((a) => a.id === r.id));
    const by = r.doneAt
      ? []
      : [...new Set([...(opens ? [opens] : []), ...working.map((s) => s.id)])].filter(
          (id) => id !== r.home && spaces.has(id),
        );
    return {
      key: r.id,
      id: r.id,
      title: r.title,
      space: homeOf(r),
      status,
      ...(standing.ask && { ask: standing.ask }),
      ...(asks.length && { asks }),
      ...(standing.since && { since: standing.since }),
      ...(standing.starts && { starts: standing.starts }),
      ...(standing.elsewhere && { elsewhere: true }),
      ...(opens && opens !== r.home && { opens }),
      ...(by.length && { by: by.map(spaceOf) }),
      ...(r.doneAt && { doneAt: r.doneAt }),
      ...(r.end && { end: r.end }),
      ...(subtasks.length && { subtasks }),
    };
  };

  /** Whether a request is the asked space's: it belongs there, its agent is on it, or something waits there for it. */
  const shows = (r: StoredRequest) =>
    !space ||
    r.home === space ||
    (!r.doneAt &&
      (now.some((s) => s.id === space && s.request === r.id) ||
        [...blocks, ...queued].some((w) => w.space === space && w.request === r.id)));
  const shown = tracker.requests.filter(shows);
  /** Listed itself, rather than under one it's a part of. */
  const isTop = (r: StoredRequest) =>
    !tracker.upFrom(r.parent).some((above) => (r.doneAt || !above.doneAt) && shown.includes(above));

  const board: TrackerBoard = { blocked: [], open: [], queued: [], sleeping: [], done: [], older: false };
  const list = (card: TrackerCard) => board[card.status === "running" ? "open" : card.status].push(card);
  const recent = new Date(Date.now() - DONE_MS).toISOString();
  for (const r of shown.filter(isTop)) {
    const isOlder = !!r.doneAt && r.doneAt < recent;
    board.older ||= isOlder;
    if (older || !isOlder) list(cardOf(r));
  }

  // What belongs to no request: a card for each space with something going on that's about none, what the user sent that
  // still waits, and what's set to start once.
  for (const s of now) {
    if (space && s.id !== space) continue;
    const asked = blocks.filter((b) => b.space === s.id && !b.request);
    const going = mostPressing(standings(s.request || s.finished ? [] : [s], asked));
    if (!going) continue;
    const { opens: _, ...standing } = going;
    const asks = asksOf(standing.status, asked);
    list({
      key: `space:${s.id}`,
      ...(s.title && !standing.ask && { title: s.title }),
      space: spaceOf(s.id),
      ...standing,
      ...(asks.length && { asks }),
    });
  }
  for (const { entry, space: id } of waiting) {
    if (entry.kind !== "user" || entry.from || (space && id !== space)) continue;
    list({
      key: `entry:${entry.id}`,
      title: titleOf(entry),
      message: { id: entry.id, text: entry.text },
      space: spaceOf(id),
      status: "queued",
      since: entry.createdAt,
      starts: { on: "agent_free" },
    });
  }
  for (const t of oneTime) {
    if ((space && t.spaceId !== space) || tracker.requests.some((r) => r.id === t.request && !r.doneAt)) continue;
    list({
      key: `schedule:${t.id}`,
      title: t.name,
      schedule: t.id,
      space: spaceOf(t.spaceId),
      status: "queued",
      starts: { on: "time", ...(t.nextRun && { at: t.nextRun }) },
    });
  }

  board.blocked.sort(byTime((c) => c.since));
  board.open.sort((a, b) => pressing(a) - pressing(b) || byTime((c) => c.since)(a, b));
  board.queued.sort(byTime((c) => c.starts?.at ?? c.since));
  board.sleeping.sort(byTime((c) => c.since));
  board.done.sort(byTime((c) => c.doneAt));
  return board;
}

const titleOf = ({ text }: InboxEntry) => clip(oneLine(text), 200);
