import type { TrackerBoard, Usage } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { makeServer, stopServers, until } from "../chain/testing/server";
import { chatOnly } from "../machines/levels";
import { stoppedAt } from "./import";
import { TaskStarter } from "./starter";

// Meatspace starting agents on the tasks they left, end to end with the fake agent.

afterEach(async () => {
  vi.restoreAllMocks();
  await stopServers();
});

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function setup(more: Parameters<typeof makeServer>[4] = {}) {
  const s = makeServer(undefined, undefined, undefined, undefined, more);
  const state = { mayStart: true, usage: {} as Usage };
  const starter = new TaskStarter({
    ...s,
    schedules: s.tasks,
    levels: chatOnly(),
    mayStart: () => state.mayStart,
    usage: async () => state.usage,
  });
  /** Looks for something to start as if `ms` had passed since the last turns. */
  const tick = async (ms = 20 * MIN) => {
    const now = Date.now;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + ms);
    await starter.tick().finally(() => clock.mockRestore());
  };
  /** The titles of the tasks an agent was started on, in order. */
  const started = () =>
    s.tracker.requests
      .filter((r) => r.startedAt)
      .sort((a, b) => (a.startedAt as string).localeCompare(b.startedAt as string))
      .map((r) => r.title);
  const board = async () => (await (await s.call("/requests")).json()) as TrackerBoard;
  const add = (agent: string, title: string) =>
    s.result(agent, "tracker", { action: "add", title }).then((r: { id: string }) => r.id);
  const find = (id: string) => {
    const request = s.tracker.requests.find((r) => r.id === id);
    if (!request) throw new Error("no such task");
    return request;
  };
  /** Until the agent has taken what it was started on, and its turn is over. */
  const done = async (agent: string) => {
    await until(async () => (await s.inboxOf(agent)).every((e) => e.deliveredAt), "delivered");
    await s.idle(agent);
  };
  return { s, state, starter, tick, started, board, add, find, done };
}

test("an agent that left a task is started on it once, and then it's the user's turn", async () => {
  const { s, tick, started, board, add, done } = setup();
  const agent = await s.startSpace(await s.createSpace("Garden"));
  const id = await add(agent, "Dig the beds");
  // The user wrote just now, and may go on.
  await tick(2 * MIN);
  expect(started()).toEqual([]);
  await tick();
  expect(started()).toEqual(["Dig the beds"]);
  await done(agent);
  const [entry] = await s.inboxOf(agent);
  expect(entry).toMatchObject({ kind: "tracker", request: id });
  expect(entry?.text).toContain(`"Dig the beds", id ${id}`);
  await until(async () => (await board()).blocked.length, "waiting for the user");
  expect((await board()).blocked).toMatchObject([{ id }]);
  await tick(5 * DAY);
  expect(await s.inboxOf(agent)).toHaveLength(1);
}, 30_000);

test("an agent with several takes one at a time, the one worked on last first", async () => {
  const { s, tick, started, add, find, done } = setup();
  const agent = await s.startSpace(await s.createSpace("Garden"));
  for (const [title, hours] of [
    ["Dig", 3],
    ["Sow", 1],
    ["Water", 2],
  ] as const) {
    const request = find(await add(agent, title));
    request.createdAt = request.openedAt = ago(hours * 60 * MIN);
    request.workedAt = undefined;
  }
  // Each `add` was a turn on the task before it.
  for (const r of s.tracker.requests) r.workedAt = undefined;
  await tick();
  expect(started()).toEqual(["Sow"]);
  await done(agent);
  // It has just ended.
  await tick(0);
  expect(started()).toEqual(["Sow"]);
  await tick();
  await done(agent);
  await tick();
  expect(started()).toEqual(["Sow", "Water", "Dig"]);
}, 30_000);

test("nothing starts on hold or while the plan is used up, which the board says", async () => {
  const { s, state, starter, tick, started, add } = setup();
  const space = await s.createSpace("Garden");
  const agent = await s.startSpace(space);
  await add(agent, "Dig the beds");
  state.mayStart = false;
  await tick();
  expect(started()).toEqual([]);
  state.mayStart = true;
  const resetsAt = ago(-3 * 60 * MIN);
  state.usage = { fiveHour: { percent: 100, resetsAt } };
  await tick();
  expect(started()).toEqual([]);
  expect(starter.limitedUntil(space.id)).toBe(resetsAt);
  state.usage = { fiveHour: { percent: 2 } };
  await tick(4 * 60 * MIN);
  expect(started()).toEqual(["Dig the beds"]);
}, 30_000);

test("a task that waits for another starts once that's done, also after it was started before", async () => {
  const { s, tick, board, add, find } = setup();
  const agent = await s.startSpace(await s.createSpace("Garden"));
  const helper = await s.startSpace(await s.createSpace("Shop"));
  const sow = await add(agent, "Sow");
  const seed = await add(helper, "Order seed");
  s.tracker.started(sow);
  const wait = (who: string, id: string, after?: string) => s.tool(who, "tracker", { action: "wait", id, after });
  expect((await wait(agent, sow)).result.isError).toBe(true);
  expect((await wait(agent, sow, sow)).result.isError).toBe(true);
  expect((await wait(agent, sow, seed)).result.isError).toBeFalsy();
  expect((await wait(helper, seed, sow)).result.isError).toBe(true);
  expect(await s.result(agent, "tracker", { action: "list" })).toMatchObject([{ id: sow, waitsFor: seed }]);
  expect((await board()).queued).toContainEqual(
    expect.objectContaining({ id: sow, starts: { on: "task_done", task: "Order seed" } }),
  );
  await s.result(helper, "tracker", { action: "finish", id: seed });
  expect(find(sow)).toMatchObject({ waits: undefined, startedAt: undefined });
  await tick();
  expect(find(sow).startedAt).toBeTruthy();
}, 30_000);

test("a turn the user stopped isn't started again; once they write, it goes on", async () => {
  const { s, tick, started, board, add } = setup();
  const agent = await s.startSpace(await s.createSpace("Garden"));
  const id = await add(agent, "Dig the beds");
  await s.prompt(agent, "wait");
  await until(() => s.state(agent) === "running", "running");
  await s.call(`/agents/sessions/${agent}/cancel`, { method: "POST" });
  await s.idle(agent);
  expect((await board()).blocked).toMatchObject([{ id, ask: { kind: "stopped" } }]);
  await tick();
  expect(started()).toEqual([]);
  await s.ask(agent, "go on");
  expect((await board()).queued).toMatchObject([{ id }]);
  await tick();
  expect(started()).toEqual(["Dig the beds"]);
}, 30_000);

test("old tasks start one after another across spaces, and new ones don't wait for them", async () => {
  const { s, tick, started, add, find, done } = setup();
  const agents = [];
  for (const [i, name] of ["Garden", "Shop", "Shed"].entries()) {
    const agent = await s.startSpace(await s.createSpace(name));
    const request = find(await add(agent, name));
    request.createdAt = request.openedAt = request.workedAt = ago((i + 2) * DAY);
    agents.push(agent);
  }
  const [garden, shop, shed] = agents as [string, string, string];
  await tick();
  expect(started()).toEqual(["Garden"]);
  await done(garden);
  // Its agent is still at it.
  await s.prompt(garden, "wait");
  await until(() => s.state(garden) === "running", "running");
  await tick();
  expect(started()).toEqual(["Garden"]);
  await add(shed, "New");
  await tick();
  expect(started()).toEqual(["Garden", "New"]);
  await s.call(`/agents/sessions/${garden}/cancel`, { method: "POST" });
  await s.idle(garden);
  await tick();
  expect(started()).toEqual(["Garden", "New", "Shop"]);
  await done(shop);
}, 30_000);

test("a task the user adds to a space without an agent starts one; one that can't start says why", async () => {
  const { s, tick, board, find } = setup();
  const space = await s.createSpace("Garden");
  const add = async (title: string) =>
    ((await (await s.call("/requests", { method: "POST", body: { space: space.id, title } })).json()) as { id: string })
      .id;
  const id = await add("Dig the beds");
  await tick();
  expect(find(id).startedAt).toBeTruthy();
  const agent = await until(() => s.spaceAgents.of(space.id)?.id, "an agent");
  await until(async () => (await s.inboxOf(agent)).length, "its message");

  const other = await s.createSpace("Shop");
  await s.call("/requests", { method: "POST", body: { space: other.id, title: "Order seed" } });
  vi.spyOn(s.spaceAgents, "post").mockRejectedValueOnce(new Error("no room"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  await tick();
  const failed = s.tracker.requests.find((r) => r.title === "Order seed");
  expect(failed?.said).toBe("Its agent couldn't be started: no room");
  if (failed) failed.startedAt = ago(5 * MIN);
  expect((await board()).blocked).toContainEqual(
    expect.objectContaining({ title: "Order seed", ask: { kind: "left", text: failed?.said } }),
  );
}, 30_000);

test("a task for a space without an agent starts one only if the user added it or it waited its turn", async () => {
  const { s, tick, started, board, add, find } = setup();
  const agent = await s.startSpace(await s.createSpace("Garden"));
  const seed = await add(agent, "Order seed");
  const shop = await s.createSpace("Shop");
  const handed = s.tracker.handOver(agent, "Sell the harvest", shop.id)(shop.id) as string;
  s.tracker.move(handed);
  find(handed).createdAt = ago(5 * MIN);
  const notStarted = expect.objectContaining({ id: handed, ask: { kind: "not_started" } });
  await s.call(`/requests/${handed}`, { method: "PATCH", body: { title: "Sell all of it" } });
  expect((await board()).blocked).toContainEqual(notStarted);
  s.tracker.wait(handed, seed);
  s.tracker.finish(seed);
  await tick();
  expect(started()).toEqual(["Sell all of it"]);
}, 30_000);

test("an agent stopped before stops were kept isn't started, until its next turn", async () => {
  const { s, tick, started, add } = setup();
  const stopped = await s.startSpace(await s.createSpace("Garden"));
  const lastStop = async () => stoppedAt((await s.activityOf(stopped)) as Parameters<typeof stoppedAt>[0]);
  expect(await lastStop()).toBeUndefined();
  await s.prompt(stopped, "wait");
  await until(() => s.state(stopped) === "running", "running");
  await s.call(`/agents/sessions/${stopped}/cancel`, { method: "POST" });
  await s.idle(stopped);
  const at = await lastStop();
  expect(at).toBeTruthy();
  // One whose stop isn't kept anywhere.
  const shop = await s.createSpace("Shop");
  const agent = await s.startSpace(shop);
  await add(agent, "Order seed");
  const note = () => s.tracker.noteOldStops((id) => (id === agent ? at : undefined));
  note();
  await tick();
  expect(started()).toEqual([]);
  await s.ask(agent, "go on");
  // It's done once only.
  note();
  // Whether the reply needs the user is judged first.
  await until(() => !s.tracker.workOf(shop.id).judging, "judged");
  await tick();
  expect(started()).toEqual(["Order seed"]);
}, 30_000);

test("a stop from before stops were kept holds the task its space was on, also once it's on another", async () => {
  const { s, tick, started, add, find, done } = setup();
  const space = await s.createSpace("Garden");
  const agent = await s.startSpace(space);
  const sow = await add(agent, "Sow");
  const dig = await add(agent, "Dig the beds");
  s.tracker.noteOldStops((id) => (id === agent ? new Date().toISOString() : undefined));
  await s.spaceAgents.post(space.id, { from: null, kind: "message", text: "Sow now", request: sow });
  await done(agent);
  await until(() => !s.tracker.workOf(space.id).judging, "judged");
  await tick();
  expect(find(dig).stopped).toBeTruthy();
  expect(started()).toEqual(["Sow"]);
  await done(agent);
  await tick();
  expect(started()).toEqual(["Sow"]);
}, 30_000);

test("the log tells whether an agent was stopped and had no turn since", () => {
  const log = (...events: object[]) =>
    stoppedAt(events.map((e, i) => ({ ts: `${i}`, ...e })) as Parameters<typeof stoppedAt>[0]);
  const prompt = { type: "prompt", text: "Dig" };
  const cancelled = { type: "turn_end", stopReason: "cancelled" };
  const task = (state: string, more = {}) => ({ type: "background_task", taskId: "t", state, ...more });
  const own = task("running", { taskType: "turn" });
  expect(log(prompt, cancelled)).toBe("1");
  expect(log(prompt, { type: "turn_end", stopReason: "end_turn" })).toBeUndefined();
  expect(log(prompt, cancelled, prompt)).toBeUndefined();
  expect(log(prompt, cancelled, prompt, { type: "turn_over" })).toBeUndefined();
  expect(log(prompt, cancelled, { type: "own_turn" })).toBeUndefined();
  expect(log(own, task("stopped"))).toBe("1");
  expect(log(own, task("completed"))).toBeUndefined();
  expect(log(task("running"), task("stopped", { byUser: true }))).toBe("1");
  // An agent ending its own background work isn't a stop.
  expect(log(task("running"), task("stopped"))).toBeUndefined();
  expect(log(prompt, cancelled, own)).toBeUndefined();
});

test("reopening a task that's open already, from an old board, doesn't have it started again", async () => {
  const { s, add, find } = setup();
  const agent = await s.startSpace(await s.createSpace("Garden"));
  const id = await add(agent, "Dig the beds");
  s.tracker.started(id);
  s.tracker.change(id, { done: false });
  expect(find(id).startedAt).toBeTruthy();
  s.tracker.change(id, { done: true });
  s.tracker.change(id, { done: false });
  expect(find(id).startedAt).toBeUndefined();
}, 30_000);

test("a task written over a link isn't started on, or told its agent, once the link may not write it", async () => {
  let why: string | undefined = "not run: written over a link that was lowered";
  const { s, tick, started, board, done } = setup({ linkRefuses: () => why });
  const made = await s.createSpace("Garden");
  const space = made.id;
  const id = s.tracker.addByUser(space, "Dig the beds", "l1").id;
  await tick(2 * MIN);
  expect(started()).toEqual([]);
  expect((await board()).blocked).toMatchObject([{ id, ask: { kind: "lapsed", text: why } }]);
  const agent = await s.startSpace(made);
  expect((await s.result(agent, "tracker", { action: "list" }))[0].title).not.toContain("Dig");
  // Reworded here, it's this user's words.
  s.tracker.change(id, { title: "Dig two beds" });
  await tick();
  expect(started()).toEqual(["Dig two beds"]);
  await done(agent);
  expect((await s.inboxOf(agent)).at(-1)?.link).toBeUndefined();

  // One that may still write it: its turn is marked with it, so another link isn't shown it.
  why = undefined;
  s.tracker.finish(id);
  s.tracker.addByUser(space, "Water them", "l1");
  await tick();
  await done(agent);
  expect((await s.inboxOf(agent)).at(-1)).toMatchObject({ kind: "tracker", link: "l1" });
}, 30_000);

test("what's done over a link reaches no space the link isn't shown, and only so much is added over one", async () => {
  let hidden = "";
  const { s, board } = setup({
    linkRefuses: ({ spaceId, output }) => ([spaceId, output?.spaceId].includes(hidden) ? "not shown" : undefined),
  });
  const garden = await s.createSpace("Garden");
  const other = await s.createSpace("Other");
  hidden = other.id;
  const agent = await s.startSpace(other);
  const id = s.tracker.addByUser(garden.id, "Dig the beds", "l1").id;
  // The other space's agent goes on with it, so it's told about it: but not the link's words.
  s.tracker.resume(other.id, id);
  const said = async () => JSON.stringify(await s.result(agent, "tracker", { action: "list" }));
  expect(await said()).not.toContain("Dig the beds");
  expect(s.tracker.tell(other.id).userEdited).toBe(false);
  s.tracker.change(id, { title: "Dig two beds" }, "l1");
  expect(s.tracker.tell(other.id)).toMatchObject({ userEdited: false });
  expect(await said()).not.toContain("Dig two beds");

  // It's marked as needing the user there, which finishing over the link leaves as it is, unlike finishing here.
  const mark = () => {
    s.tracker.block(other.id, id, "which bed", agent);
    s.spaces.markNeedsYou(other.id, true);
  };
  mark();
  s.tracker.change(id, { done: true }, "l1");
  expect(s.spaces.get(other.id).settings.needsYou).toBe(true);
  expect((await board()).done).toMatchObject([{ id }]);
  s.tracker.change(id, { done: false }, "l1");
  mark();
  s.tracker.finish(id);
  expect(s.spaces.get(other.id).settings.needsYou).toBeFalsy();

  for (let i = 0; i < 30; i++) s.tracker.addByUser(garden.id, `Task ${i}`, "l1");
  expect(() => s.tracker.addByUser(garden.id, "One more", "l1")).toThrow("too many open tasks");
  expect(() => s.tracker.change(id, { done: false }, "l1")).toThrow("too many open tasks");
  // The user's own aren't counted or held back.
  expect(() => s.tracker.addByUser(garden.id, "Mine")).not.toThrow();
}, 30_000);
