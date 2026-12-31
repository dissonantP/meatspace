import type { InboxEntry, RequestStatus, TrackerBoard, TrackerCard } from "@meatspace/shared";
import { asksOf, mostPressing, type Standing, type StandingOptions, standingsNow } from "./standing";
import { clip, oneLine, type StoredRequest } from "./store";

/** How long a finished request stays on the board without asking for older ones. */
const DONE_MS = 24 * 3600_000;

const DONE: Standing = { status: "done" };

const byTime = (key: (c: TrackerCard) => string | undefined) => (a: TrackerCard, b: TrackerCard) =>
  (key(a) ?? "").localeCompare(key(b) ?? "");

/** The user's requests by how they stand now, across all spaces or for one (`space`), with every finished one if `older`. */
export function boardOf(
  o: StandingOptions,
  { space, older = false }: { space?: string; older?: boolean } = {},
): TrackerBoard {
  const { tracker, spaces } = o;
  const { now, waiting, queued, oneTime, blocksOn, blocksOfNone, standings, ownStanding } = standingsNow(o);

  const spaceOf = (id: string): TrackerCard["space"] => {
    const { name, settings } = spaces.get(id);
    return { id, name, ...(settings.color && { color: settings.color }) };
  };
  const homeOf = (r: StoredRequest): TrackerCard["space"] =>
    spaces.has(r.home)
      ? spaceOf(r.home)
      : { id: r.home, name: r.homeName, ...(r.homeColor && { color: r.homeColor }), gone: true };

  /** A finished one only has its finished parts: what's still open of it is listed by itself. */
  const cardOf = (r: StoredRequest, listed = true): TrackerCard => {
    const parts = tracker.requests.filter((p) => p.parent === r.id && (!listed || !r.doneAt || p.doneAt));
    const subtasks = parts.map((p) => cardOf(p, listed && !!r.doneAt));
    const own = ownStanding(r);
    const { opens, ...standing }: Standing =
      r.doneAt && listed
        ? DONE
        : (mostPressing([...(own ? [own] : []), ...subtasks.map((c) => ({ ...c, opens: c.opens ?? c.space.id }))]) ??
          DONE);
    const { status } = standing;
    const asks = [
      ...(r.doneAt ? [] : asksOf(status, blocksOn(r))),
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
      ...(opens && opens !== r.home && { opens }),
      ...(by.length && { by: by.map(spaceOf) }),
      ...(r.doneAt && { doneAt: r.doneAt }),
      ...(r.end && { end: r.end }),
      ...(r.handed && { on: o.linkName?.(r.handed.link) ?? "a removed link" }),
      ...(subtasks.length && { subtasks }),
    };
  };

  /** Whether a request is the asked space's: it belongs there, its agent is on it, or something waits there for it. */
  const shows = (r: StoredRequest) =>
    !space ||
    r.home === space ||
    (!r.doneAt &&
      (now.some((s) => s.id === space && s.request === r.id) ||
        [...blocksOn(r), ...queued.filter((q) => q.request === r.id)].some((w) => w.space === space)));
  const shown = tracker.requests.filter(shows);
  /** Listed itself, rather than under one it's a part of. */
  const isTop = (r: StoredRequest) =>
    !tracker.upFrom(r.parent).some((above) => (r.doneAt || !above.doneAt) && shown.includes(above));

  const board: TrackerBoard = { blocked: [], running: [], queued: [], sleeping: [], done: [], older: false };
  const list = (card: TrackerCard) => board[card.status].push(card);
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
    const asked = blocksOfNone(s.id);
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
  board.running.sort(byTime((c) => c.since));
  board.queued.sort(byTime((c) => c.starts?.at ?? c.since));
  board.sleeping.sort(byTime((c) => c.since));
  board.done.sort(byTime((c) => c.doneAt));
  return board;
}

/**
 * How each request stands, by the same as the board and its parts with it, for one that's told elsewhere; undefined
 * once it's gone, or was closed with its space. The standings are read once, and only if something's unfinished.
 */
export function statusesOf(o: StandingOptions): (request: string) => RequestStatus | undefined {
  let own: ReturnType<typeof standingsNow>["ownStanding"] | undefined;
  const of = (r: StoredRequest): RequestStatus => {
    if (r.doneAt) return "done";
    own ??= standingsNow(o).ownStanding;
    const parts = o.tracker.requests.filter((p) => p.parent === r.id).map((p) => ({ status: of(p) }));
    const mine = own(r);
    return mostPressing([...(mine ? [mine] : []), ...parts])?.status ?? "done";
  };
  return (id) => {
    const request = o.tracker.requests.find((r) => r.id === id);
    return request && request.end !== "space_deleted" ? of(request) : undefined;
  };
}

const titleOf = ({ text }: InboxEntry) => clip(oneLine(text), 200);
