import { expect, test } from "vitest";
import { type BoardOptions, boardOf } from "./board";
import type { StoredRequest } from "./store";
import type { WorkOf } from "./tracker";

const T = (min: number) => new Date(Date.parse("2026-03-04T12:00:00Z") + min * 60_000).toISOString();

type State = Record<string, unknown>;

/** A board of one request, "r", of space "home", with space "helper" beside it. Each space's agent has its name as its id. */
function board(o: {
  /** Which spaces are on the request, with their agent's state and turn times. */
  on?: Record<string, { state?: State; startedAt?: string; endedAt?: string }>;
  /** Other spaces' states. */
  states?: Record<string, State>;
  waiting?: Record<string, { id?: string; kind: string; text: string; asks?: string[] }[]>;
  limited?: Record<string, string>;
  permission?: string;
  /** What each space needs the user for. */
  needs?: Record<string, WorkOf["needs"]>;
  schedules?: State[];
  request?: Partial<StoredRequest>;
  space?: string;
}) {
  const names = ["home", "helper"];
  const request = { id: "r", title: "Make a page", home: "home", homeName: "home", createdAt: T(0), ...o.request };
  const options = {
    tracker: {
      requests: [request],
      resolve: (asks?: string[]) => (asks?.includes("ask") ? ["r"] : []),
      workOf: (id: string) => ({ on: o.on?.[id] ? ["r"] : [], ...o.on?.[id], needs: o.needs?.[id] }),
    },
    spaces: {
      list: () => names.map((id) => ({ id })),
      has: (id: string) => names.includes(id),
      get: (id: string) => ({ id, name: id, settings: {} }),
    },
    spaceAgents: { stateOf: (id: string) => ({ state: "idle", agentId: id, ...o.states?.[id], ...o.on?.[id]?.state }) },
    agents: {
      limitCutOffs: () => Object.entries(o.limited ?? {}).map(([id, notBefore]) => ({ id, notBefore })),
      ofSpace: (id: string) =>
        o.permission === id ? { waiting: { kind: "permission", text: "Run tests", since: T(3) } } : undefined,
    },
    inbox: {
      waiting: (id: string) => (o.waiting?.[id] ?? []).map((e, i) => ({ id: `${id}${i}`, createdAt: T(5), ...e })),
    },
    schedules: { list: () => o.schedules ?? [] },
  } as unknown as BoardOptions;
  const { blocked, working, queued, done } = boardOf(options, o.space ? { space: o.space } : {});
  return { blocked, working, queued, done };
}
const none = { blocked: [], working: [], queued: [], done: [] };
const card = { id: "r", title: "Make a page" };

test("a request runs while an agent on it works, in any space, from when its turn started", () => {
  const working = { state: "working" };
  const running = board({ on: { helper: { state: working, startedAt: T(2), endedAt: T(1) } } });
  expect(running).toMatchObject({ ...none, working: [{ ...card, running: true, since: T(2) }] });
  // A turn the agent started by itself: nobody noted when.
  const own = board({ on: { home: { state: working, startedAt: T(1), endedAt: T(2) } } }).working[0];
  expect(own).toMatchObject({ running: true });
  expect(own?.since).toBeUndefined();
  const stalled = board({ on: { home: {} }, request: { workedAt: T(4) } }).working[0];
  expect(stalled).toMatchObject({ since: T(4) });
  expect(stalled?.running).toBeUndefined();
});

test("a request waits for the user when an agent on it does, and opens the space it's needed in", () => {
  const blocked = { state: "blocked" };
  expect(board({ on: { home: {}, helper: { state: blocked } }, permission: "helper" })).toMatchObject({
    ...none,
    blocked: [{ ...card, opens: "helper", ask: { kind: "permission", text: "Run tests" }, since: T(3) }],
  });
  const login = { ...blocked, loginRequired: true };
  expect(board({ on: { home: { state: login } } }).blocked).toMatchObject([{ ...card, ask: { kind: "login" } }]);
  const crashed = { state: "crashed", crash: { at: T(6) } };
  expect(board({ on: { home: { state: crashed } } }).blocked).toMatchObject([
    { ...card, ask: { kind: "crash" }, since: T(6) },
  ]);
  // Of no request: a line of its own.
  expect(board({ states: { helper: crashed } }).blocked).toMatchObject([
    { key: "space:helper", ask: { kind: "crash" } },
  ]);
  const what = "Pick a color";
  expect(board({ needs: { helper: { for: ["r"], what } } })).toMatchObject({
    ...none,
    blocked: [{ ...card, opens: "helper", ask: { kind: "asked", text: what } }],
  });
  expect(board({ needs: { helper: { for: [], at: T(1) } } }).blocked).toMatchObject([
    { key: "space:helper", ask: { kind: "asked" }, since: T(1) },
  ]);
});

test("only what starts by itself is queued: a waiting message, a one-time schedule, the limit's reset", () => {
  const message = { kind: "message", text: "make it", asks: ["ask"] };
  expect(board({ waiting: { helper: [message] } })).toMatchObject({
    ...none,
    queued: [{ ...card, starts: { on: "agent_free" } }],
  });
  expect(board({ on: { home: {} }, limited: { home: T(60) } })).toMatchObject({
    ...none,
    queued: [{ ...card, starts: { on: "limit_reset", at: T(60) } }],
  });
  // Cut off before there was a card for it.
  expect(board({ limited: { helper: T(60) } }).queued).toMatchObject([
    { key: "space:helper", starts: { on: "limit_reset", at: T(60) } },
  ]);
  const once = {
    id: "t",
    name: "Check it",
    spaceId: "home",
    enabled: true,
    nextRun: T(90),
    schedule: "2099-01-01T09:00:00",
  };
  expect(board({ schedules: [{ ...once, asks: ["ask"] }] })).toMatchObject({
    ...none,
    queued: [{ ...card, starts: { on: "time", at: T(90) } }],
  });
  expect(board({ schedules: [once] }).queued).toMatchObject([
    { title: "Check it", schedule: "t", starts: { at: T(90) } },
  ]);
  const own = { id: "e", kind: "user", text: "Make\nit" };
  expect(board({ waiting: { helper: [own] } }).queued).toMatchObject([
    { title: "Make it", message: { id: "e", text: "Make\nit" }, space: { id: "helper" } },
  ]);
  expect(board({ schedules: [{ ...once, enabled: false }] }).queued).toEqual([]);
  expect(board({ schedules: [{ ...once, schedule: "0 7 * * *" }] }).queued).toEqual([]);
});

test("one space's board has what it was asked for and what it helps with", () => {
  expect(board({ space: "helper" })).toEqual(none);
  expect(board({ space: "helper", on: { helper: {} } }).working).toMatchObject([card]);
  expect(board({ space: "home" }).working).toMatchObject([card]);
});
