import { expect, test } from "vitest";
import { boardOf, statusesOf } from "./board";
import type { StandingOptions } from "./standing";
import type { StoredRequest } from "./store";
import { askKey, type WorkOf } from "./tracker";

const T = (min: number) => new Date(Date.parse("2026-03-04T12:00:00Z") + min * 60_000).toISOString();

type State = Record<string, unknown>;

/** A board of one request, "r", of space "home", with space "helper" beside it. Each space's agent has its name as its id. */
function options(o: {
  /** Which spaces are on the request, with their agent's state and turn times. */
  on?: Record<string, { state?: State; request?: string; startedAt?: string; endedAt?: string }>;
  /** Other spaces' states. */
  states?: Record<string, State>;
  waiting?: Record<string, { id?: string; kind: string; text: string; request?: string }[]>;
  limited?: Record<string, string>;
  permission?: string;
  /** What each space needs the user for. */
  needs?: Record<string, WorkOf["needs"]>;
  schedules?: State[];
  request?: Partial<StoredRequest>;
  /** Parts of it, and other requests. */
  more?: (Partial<StoredRequest> & { id: string })[];
  /** What the user put aside, by space. */
  aside?: Record<string, string[]>;
  space?: string;
}) {
  const names = ["home", "helper"];
  const request = { id: "r", title: "Make a page", home: "home", homeName: "home", createdAt: T(0), ...o.request };
  const requests: StoredRequest[] = [request, ...(o.more ?? []).map((m) => ({ ...request, title: m.id, ...m }))];
  const made = {
    tracker: {
      requests,
      landing: (_: string, about?: string) => about,
      lapsed: () => undefined,
      blockedIn: (space: string) =>
        requests.flatMap((r) => (!r.doneAt && r.blocked?.space === space ? [{ id: r.id, ...r.blocked }] : [])),
      upFrom: (id?: string): StoredRequest[] => {
        const r = requests.find((x) => x.id === id);
        return r ? [r, ...made.tracker.upFrom(r.parent)] : [];
      },
      workOf: (id: string) => ({
        request: o.on?.[id] && "r",
        ...o.on?.[id],
        on: o.on?.[id] && (o.on[id].request ?? "r"),
        needs: o.needs?.[id],
        aside: o.aside?.[id] ?? [],
      }),
    },
    spaces: {
      list: () => names.map((id) => ({ id })),
      has: (id: string) => names.includes(id),
      held: () => undefined,
      get: (id: string) => ({ id, name: id, settings: {} }),
    },
    spaceAgents: { stateOf: (id: string) => ({ state: "idle", agentId: id, ...o.states?.[id], ...o.on?.[id]?.state }) },
    agents: {
      wakesAt: () => undefined,
      limitCutOffs: () => Object.entries(o.limited ?? {}).map(([id, notBefore]) => ({ id, notBefore })),
      ofSpace: (id: string) =>
        o.permission === id ? { waiting: { kind: "permission", text: "Run tests", since: T(3) } } : undefined,
    },
    inbox: {
      waiting: (id: string) => (o.waiting?.[id] ?? []).map((e, i) => ({ id: `${id}${i}`, createdAt: T(5), ...e })),
    },
    schedules: { list: () => o.schedules ?? [] },
  } as unknown as StandingOptions;
  return made;
}
function board(o: Parameters<typeof options>[0]) {
  const { older: _, ...columns } = boardOf(options(o), o.space ? { space: o.space } : {});
  return columns;
}
const none = { blocked: [], running: [], queued: [], sleeping: [], done: [] };
const card = { id: "r", title: "Make a page" };

test("a request runs while an agent on it works, in any space, from when its turn started", () => {
  const working = { state: "working" };
  const running = board({ on: { helper: { state: working, startedAt: T(2), endedAt: T(1) } } });
  expect(running).toMatchObject({ ...none, running: [{ ...card, status: "running", since: T(2) }] });
  // A turn the agent started by itself: nobody noted when.
  const own = board({ on: { home: { state: working, startedAt: T(1), endedAt: T(2) } } }).running[0];
  expect(own).toMatchObject({ status: "running" });
  expect(own?.since).toBeUndefined();
  // Nobody works on it: it starts by itself.
  const left = board({ on: { home: {} }, request: { workedAt: T(4) } });
  expect(left).toMatchObject({ ...none, queued: [{ ...card, starts: { on: "in_turn" }, since: T(4) }] });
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
  expect(board({ needs: { helper: { request: "r", ask: { kind: "asked", text: what } } } })).toMatchObject({
    ...none,
    blocked: [{ ...card, opens: "helper", ask: { kind: "asked", text: what } }],
  });
  // Asked about nothing, whatever the space is on now.
  const other = { ask: { kind: "asked" as const, text: "Which one?" } };
  expect(board({ on: { helper: {} }, needs: { helper: other } })).toMatchObject({
    blocked: [{ key: "space:helper", ask: { text: "Which one?" } }],
    queued: [card],
  });
  expect(board({ needs: { helper: { ask: { kind: "asked", text: "Which one?" }, at: T(1) } } }).blocked).toMatchObject([
    { key: "space:helper", ask: { kind: "asked", text: "Which one?" }, since: T(1) },
  ]);
});

test("only what starts by itself is queued: a waiting message, a one-time schedule, the limit's reset", () => {
  const message = { kind: "message", text: "make it", request: "r" };
  const done = { doneAt: T(1) };
  expect(board({ waiting: { helper: [message] } })).toMatchObject({
    ...none,
    queued: [{ ...card, starts: { on: "agent_free" } }],
  });
  expect(board({ on: { home: {} }, limited: { home: T(60) } })).toMatchObject({
    ...none,
    queued: [{ ...card, starts: { on: "limit_reset", at: T(60) } }],
  });
  // Cut off before there was a card for it.
  expect(board({ limited: { helper: T(60) }, request: done }).queued).toMatchObject([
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
  expect(board({ schedules: [{ ...once, request: "r" }] })).toMatchObject({
    ...none,
    queued: [{ ...card, starts: { on: "time", at: T(90) } }],
  });
  expect(board({ schedules: [once], request: done }).queued).toMatchObject([
    { title: "Check it", schedule: "t", starts: { at: T(90) } },
  ]);
  const own = { id: "e", kind: "user", text: "Make\nit" };
  expect(board({ waiting: { helper: [own] }, request: done }).queued).toMatchObject([
    { title: "Make it", message: { id: "e", text: "Make\nit" }, space: { id: "helper" } },
  ]);
  expect(board({ schedules: [{ ...once, enabled: false }], request: done }).queued).toEqual([]);
  expect(board({ schedules: [{ ...once, schedule: "0 7 * * *" }], request: done }).queued).toEqual([]);
});

test("one space's board has what it was asked for and what it helps with", () => {
  expect(board({ space: "helper" })).toEqual(none);
  expect(board({ space: "helper", on: { helper: {} } }).queued).toMatchObject([card]);
  expect(board({ space: "home" }).queued).toMatchObject([card]);
});

test("a request shows its parts in other spaces, and stands as the most pressing of them does", () => {
  const more = [{ id: "part", parent: "r", home: "helper", homeName: "helper", doneAt: undefined }];
  const needs = { helper: { request: "part", ask: { kind: "asked" as const, text: "Which one?" }, at: T(1) } };
  const working = { helper: { state: { state: "working" }, request: "part", startedAt: T(2) } };
  expect(board({ more, on: working })).toMatchObject({
    ...none,
    running: [{ ...card, status: "running", opens: "helper", subtasks: [{ id: "part", status: "running" }] }],
  });
  expect(board({ more, on: { ...working, home: {} }, needs })).toMatchObject({
    ...none,
    blocked: [{ ...card, ask: { text: "Which one?" }, subtasks: [{ id: "part", status: "blocked" }] }],
  });
  // It names who's doing it, when that isn't only its own space.
  expect(board({ more, on: working }).running[0]?.by).toEqual([{ id: "helper", name: "helper" }]);
  expect(board({ on: { home: { state: { state: "working" } } } }).running[0]?.by).toBeUndefined();
  // The helper's own board has just its part.
  expect(board({ more, space: "helper" }).queued).toMatchObject([{ id: "part" }]);
  // Finished with a part still open: that one is listed by itself.
  const left = board({ more, request: { doneAt: new Date().toISOString() } });
  expect(left).toMatchObject({ queued: [{ id: "part" }], done: [card] });
  expect(left.done[0]?.subtasks).toBeUndefined();
});

test("what the user put aside is listed apart, with a request or without, until something else is asked", () => {
  const ask = { kind: "asked" as const, text: "Which one?" };
  const aside = { helper: [askKey("helper", "asked", T(1))] };
  const needs = (at: string, request?: string) => ({ helper: { ask, at, request } });
  expect(board({ needs: needs(T(1), "r"), aside })).toMatchObject({ ...none, sleeping: [{ ...card, ask }] });
  expect(board({ needs: needs(T(1)), aside })).toMatchObject({
    ...none,
    queued: [card],
    sleeping: [{ key: "space:helper", ask, asks: aside.helper }],
  });
  expect(board({ needs: needs(T(2), "r"), aside })).toMatchObject({ ...none, blocked: [{ ...card, ask }] });
  // While something else of it runs, it can still be brought back.
  const running = { home: { state: { state: "working" } } };
  const more = [{ id: "part", parent: "r", home: "helper" }];
  const going = [{ ...card, status: "running", asks: aside.helper }];
  expect(board({ needs: needs(T(1), "r"), aside, on: running }).running).toMatchObject(going);
  expect(board({ needs: needs(T(1), "part"), aside, on: running, more }).running).toMatchObject(going);
});

test("what nobody works on is queued with what it starts on, or waits for the user once it can't start again", () => {
  const left = (o: Parameters<typeof board>[0]) => {
    const { queued, blocked, sleeping } = board(o);
    const [one, ...others] = [...queued, ...blocked, ...sleeping].filter((c) => c.id === "r");
    expect(others).toEqual([]);
    return one;
  };
  const now = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const recent = { createdAt: now(30) };
  expect(left({ request: recent })).toMatchObject({ status: "queued", starts: { on: "agent_free" } });
  expect(left({ states: { home: { offlineHost: "box" } } })?.starts).toEqual({ on: "machine_back" });
  expect(left({ needs: { home: { ask: { kind: "asked", text: "Which?" } } } })?.starts).toEqual({
    on: "asks_answered",
  });
  const more = [{ id: "other", title: "Order seed", home: "helper" }];
  expect(left({ request: { waits: "other" }, more })?.starts).toEqual({ on: "task_done", task: "Order seed" });

  const said = { startedAt: T(6), workedAt: T(7), said: "The beds are dug." };
  expect(left({ request: said })).toMatchObject({
    status: "blocked",
    ask: { kind: "left", text: "The beds are dug." },
    since: T(7),
  });
  expect(left({ request: { stopped: T(8) } })).toMatchObject({ status: "blocked", ask: { kind: "stopped" } });
  // Nobody ever began on what another agent made a space for; the user's own tasks do start its agent.
  const empty = { home: { agentId: undefined } };
  expect(left({ states: empty })).toMatchObject({ status: "blocked", ask: { kind: "not_started" } });
  expect(left({ states: empty, request: { byUser: true } })?.ask).toEqual({ kind: "not_started" });
  expect(left({ states: empty, request: { wanted: true } })?.status).toBe("queued");
  // A briefing waits for the agent's next prompt: it starts nothing, and nothing waits for it.
  const briefing = { kind: "briefing", text: "News", request: "r" };
  expect(left({ request: { workedAt: T(4) }, waiting: { home: [briefing] } })?.starts).toEqual({ on: "in_turn" });
  // Its space is gone.
  expect(left({ request: { home: "gone" } })?.ask).toEqual({ kind: "left" });
  // Put aside, it's told apart from the space's other tasks.
  const [key] = left({ request: said })?.asks ?? [];
  expect(left({ request: said, aside: { home: [key as string] } })?.status).toBe("sleeping");
});

test("a blocked task waits for the user with what for, flag or not, until an agent works on it", () => {
  const request = { createdAt: T(0), blocked: { what: "Pick a color", at: T(2), space: "home" } };
  const asks = [askKey("home", "asked", `${T(2)} r`)];
  const waits = { ...card, status: "blocked", ask: { kind: "asked", text: "Pick a color" }, asks, since: T(2) };
  expect(board({ request })).toMatchObject({ ...none, blocked: [waits] });
  // Flagged for it, it's the same one thing to put aside.
  const needs = { home: { ask: { kind: "asked" as const, text: "Pick a color" }, at: T(2), request: "r" } };
  expect(board({ request, needs })).toMatchObject({ ...none, blocked: [waits] });
  expect(board({ request, aside: { home: asks } })).toMatchObject({ ...none, sleeping: [{ ...card, asks }] });
  const working = { home: { state: { state: "working" } } };
  expect(board({ request, on: working })).toMatchObject({ ...none, running: [card] });
  // Without a flag it doesn't keep the space's other tasks from starting.
  const more = [{ id: "other", title: "Order seed", createdAt: new Date(Date.now() - 30 * 60_000).toISOString() }];
  const other = board({ request, more: more.map((m) => ({ ...m, blocked: undefined })) });
  expect(other.queued).toMatchObject([{ id: "other", starts: { on: "agent_free" } }]);
});

test("told elsewhere, a request stands as on the board, its parts with it, and a finished one as done", () => {
  const status = statusesOf(
    options({
      on: { helper: { state: { state: "working" }, request: "part" } },
      request: { waits: "other" },
      more: [
        { id: "other", home: "helper", waits: undefined },
        { id: "part", parent: "r", home: "helper", waits: undefined },
        { id: "finished", doneAt: T(1) },
        { id: "closed", doneAt: T(1), end: "space_deleted" },
      ],
    }),
  );
  expect(status("r")).toBe("running");
  expect(status("finished")).toBe("done");
  expect(status("closed")).toBeUndefined();
  expect(status("nothing")).toBeUndefined();
});
