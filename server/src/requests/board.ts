import type { InboxEntry, TaskView, TrackerAsk, TrackerBoard, TrackerCard } from "@meatspace/shared";
import type { AgentManager } from "../agents/manager";
import type { InboxStore } from "../chain/inbox";
import { isOneTime } from "../schedule/cron";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceStore } from "../spaces/store";
import { oneLine } from "../spaces/task-list";
import { clip, type StoredRequest } from "./store";
import type { Tracker, WorkOf } from "./tracker";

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

/** Something that holds a space up for the user. */
type Block = { space: string; ask: TrackerAsk; since?: string | undefined };

const earliest = (key: (c: TrackerCard) => string | undefined) => (a: TrackerCard, b: TrackerCard) =>
  (key(a) ?? "").localeCompare(key(b) ?? "");

/** The user's requests by how they stand now, across all spaces or for one (`space`), with every finished one if `older`. */
export function boardOf(
  o: BoardOptions,
  { space, older = false }: { space?: string; older?: boolean } = {},
): TrackerBoard {
  const { tracker, spaces, spaceAgents, agents, inbox } = o;
  const board: TrackerBoard = { blocked: [], working: [], queued: [], done: [], older: false };
  const open = tracker.requests.filter((r) => !r.doneAt);
  const isOpen = (id?: string) => open.some((r) => r.id === id);

  const spaceOf = (id: string): TrackerCard["space"] => {
    const { name, settings } = spaces.get(id);
    return { id, name, ...(settings.color && { color: settings.color }) };
  };
  const homeOf = (r: StoredRequest): TrackerCard["space"] =>
    spaces.has(r.home)
      ? spaceOf(r.home)
      : { id: r.home, name: r.homeName, ...(r.homeColor && { color: r.homeColor }), gone: true };

  const now = spaces.list().map(({ id }) => ({ id, ...tracker.workOf(id), state: spaceAgents.stateOf(id) }));
  type Space = (typeof now)[number];
  const limited = new Map(agents.limitCutOffs().map((c) => [c.id, c.notBefore]));
  const waiting = now.flatMap(({ id, state }) =>
    state.agentId ? inbox.waiting(state.agentId).map((entry) => ({ entry, space: id })) : [],
  );
  const oneTime = (o.schedules?.list() ?? []).filter(
    (t) => t.enabled && !t.orphaned && t.nextRun && isOneTime(t.schedule),
  );

  const blockOf = (s: Space): Block | undefined => {
    const { state, loginRequired, crash } = s.state;
    if (state === "crashed") return { space: s.id, ask: { kind: "crash" }, since: crash?.at ?? s.endedAt };
    if (state !== "blocked") return undefined;
    const request = agents.ofSpace(s.id)?.waiting;
    if (request) return { space: s.id, ask: { kind: request.kind, text: request.text }, since: request.since };
    return loginRequired ? { space: s.id, ask: { kind: "login" }, since: s.endedAt } : undefined;
  };
  const blocks = new Map(now.flatMap((s) => [[s.id, blockOf(s)] as const]));
  const asked = (id: string, { what, at }: NonNullable<WorkOf["needs"]>): Block => ({
    space: id,
    ask: { kind: "asked", ...(what && { text: what }) },
    since: at,
  });

  /** Whether a request shows for the space asked about: it's from there, or that space is on it. */
  const shows = (r: StoredRequest, helpers: string[]) => !space || r.home === space || helpers.includes(space);

  for (const r of open) {
    const on = now.filter((s) => s.on.includes(r.id));
    const needs = now.flatMap((s) => (s.needs?.for.includes(r.id) ? [asked(s.id, s.needs)] : []));
    const queued = waiting.filter(({ entry }) => tracker.resolve(entry.asks).includes(r.id));
    if (!shows(r, [...on.map((s) => s.id), ...needs.map((n) => n.space), ...queued.map((q) => q.space)])) continue;
    const card: TrackerCard = { key: r.id, id: r.id, title: r.title, space: homeOf(r) };
    // What Meatspace itself waits on stops the agent outright, so it goes first.
    const [block] = [...on.flatMap((s) => blocks.get(s.id) ?? []), ...needs];
    const running = on.filter(
      (s) => s.state.state === "working" || s.state.state === "restarting" || s.state.backgroundSubagents,
    );
    const cutOff = on.find((s) => limited.has(s.state.agentId ?? ""));
    const scheduled = oneTime.find((t) => tracker.resolve(t.asks).includes(r.id));
    if (block) board.blocked.push(blockedCard(card, block));
    else if (running.length) {
      // A turn the agent started by itself, after its last one ended, has no start to count from.
      const since = running
        .flatMap((s) =>
          s.startedAt && (s.state.backgroundSubagents || s.startedAt > (s.endedAt ?? "")) ? s.startedAt : [],
        )
        .sort()[0];
      board.working.push({ ...card, running: true, ...(since && { since }) });
    } else if (queued[0])
      board.queued.push({ ...card, since: queued[0].entry.createdAt, starts: { on: "agent_free" } });
    else if (cutOff) {
      const at = limited.get(cutOff.state.agentId ?? "");
      board.queued.push({ ...card, starts: { on: "limit_reset", ...(at && { at }) } });
    } else if (scheduled?.nextRun) board.queued.push({ ...card, starts: { on: "time", at: scheduled.nextRun } });
    else board.working.push({ ...card, since: r.workedAt ?? r.createdAt });
  }

  // What belongs to no request: one line for each space that waits for the user, what they sent that still waits, and
  // what's set to start once.
  for (const s of now) {
    if (space && s.id !== space) continue;
    const block = s.on.length ? undefined : blocks.get(s.id);
    const first = block ?? (s.needs && !s.needs.for.length ? asked(s.id, s.needs) : undefined);
    const card = { key: `space:${s.id}`, space: spaceOf(s.id) };
    const id = s.state.agentId ?? "";
    if (first) board.blocked.push(blockedCard(card, first));
    else if (!s.on.length && limited.has(id)) {
      const at = limited.get(id);
      board.queued.push({ ...card, starts: { on: "limit_reset", ...(at && { at }) } });
    }
  }
  for (const { entry, space: id } of waiting) {
    if (entry.kind !== "user" || entry.from || (space && id !== space)) continue;
    board.queued.push({
      key: `entry:${entry.id}`,
      title: titleOf(entry),
      message: { id: entry.id, text: entry.text },
      space: spaceOf(id),
      since: entry.createdAt,
      starts: { on: "agent_free" },
    });
  }
  for (const t of oneTime) {
    if ((space && t.spaceId !== space) || tracker.resolve(t.asks).some(isOpen)) continue;
    board.queued.push({
      key: `schedule:${t.id}`,
      title: t.name,
      schedule: t.id,
      space: spaceOf(t.spaceId),
      starts: { on: "time", ...(t.nextRun && { at: t.nextRun }) },
    });
  }

  const recent = new Date(Date.now() - DONE_MS).toISOString();
  for (const r of tracker.requests) {
    if (!r.doneAt || !shows(r, [])) continue;
    if (r.doneAt < recent) {
      board.older = true;
      if (!older) continue;
    }
    board.done.push({
      key: r.id,
      id: r.id,
      title: r.title,
      space: homeOf(r),
      doneAt: r.doneAt,
      ...(r.end && { end: r.end }),
    });
  }
  board.blocked.sort(earliest((c) => c.since));
  board.working.sort(earliest((c) => c.since));
  board.queued.sort(earliest((c) => c.starts?.at ?? c.since));
  board.done.sort(earliest((c) => c.doneAt));
  return board;
}

const blockedCard = (card: TrackerCard, { space, ask, since }: Block): TrackerCard => ({
  ...card,
  ...(space !== card.space.id && { opens: space }),
  ask,
  ...(since && { since }),
});

const titleOf = ({ text }: InboxEntry) => clip(oneLine(text), 200);
