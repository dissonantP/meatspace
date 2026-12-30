import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME_SPACE_ID, type TrackerBoard } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import type { AgentEvent, AgentManager } from "../agents/manager";
import { InboxStore } from "../chain/inbox";
import { makeServer, stopServers, until } from "../chain/testing/server";
import { chatOnly } from "../machines/levels";
import type { NeedsYou } from "../spaces/needs-you";
import { SpaceStore } from "../spaces/store";
import { askKey, RequestNotFoundError, RequestRefusedError, Tracker } from "./tracker";

afterEach(stopServers);

/** The tracker over real stores, with two spaces whose agents are called "agent" and "helper". */
function setup(dir = mkdtempSync(join(tmpdir(), "meatspace-tracker-"))) {
  const spaces = new SpaceStore(dir, () => ({}));
  const spaceCalled = (name: string) =>
    spaces.list().find((s) => s.name === name) ?? spaces.create({ parentId: HOME_SPACE_ID, name, settings: {} });
  const work = spaceCalled("Work").id;
  const helper = spaceCalled("Helper").id;
  const ids: Record<string, string> = { agent: work, helper };
  let emit: (e: AgentEvent) => void = () => {};
  const session = (id: string) => (ids[id] ? { id, spaceId: ids[id], state: "idle" } : undefined);
  const agents = {
    on: (listener: typeof emit) => {
      emit = listener;
      return () => {};
    },
    get: session,
    asksUser: () => {},
    ofSpace: (spaceId: string) => session(Object.keys(ids).find((k) => ids[k] === spaceId) ?? ""),
  } as unknown as AgentManager;
  const inbox = new InboxStore(dir);
  /** What each space's agent asked in its last reply. */
  const said: Record<string, ReturnType<NeedsYou["askOf"]>> = {};
  const needsYou = { askOf: (id: string) => said[id] ?? {}, isJudging: () => false };
  const tracker = new Tracker({ dataDir: dir, spaces, agents, inbox, needsYou, levels: chatOnly() });
  const start = (id: string, request?: string, fromHost?: string) =>
    emit({ type: "turn_start", id, about: { request, title: "theirs", fromHost } });
  return {
    dir,
    spaces,
    work,
    helper,
    inbox,
    tracker,
    said,
    titles: () => tracker.requests.map((r) => `${r.title}${r.doneAt ? " (done)" : ""}`),
    mark: (id: string, needsYou: boolean) => spaces.markNeedsYou(id, needsYou),
    marked: (id: string) => spaces.get(id).settings.needsYou ?? false,
    /** The user writes, which starts a turn. */
    write: (id = "agent") => {
      emit({ type: "user_message", id, text: "words" });
      emit({ type: "turn_start", id });
    },
    /** A turn someone else starts, about a request. */
    start,
    /** A message that goes into the running turn. */
    steer: (id: string, request?: string, fromHost?: string) =>
      emit({ type: "steered", id, about: { request, fromHost } }),
    /** One agent's message starts another's turn, with a part of what it's on if `task` names one. */
    hand: (from: string, to: string, task?: string) => {
      const space = ids[to] as string;
      const request = tracker.handOver(from, task, space)(space);
      start(to, request);
      return request as string;
    },
    end: (id = "agent") => emit({ type: "turn_end", id, stopReason: "end_turn", fromUser: true, update: true }),
    /** The agent of the space adds a request; returns its id. */
    add: (title: string, space = work) => tracker.add(space, title).id,
    on: (space = work) => tracker.workOf(space).request,
    parentOf: (id: string) => tracker.requests.find((r) => r.id === id)?.parent,
  };
}

test("what the user writes goes on with what the space is on, until its agent says it's about another", () => {
  const s = setup();
  s.write();
  expect(s.on()).toBeUndefined();
  expect(s.tracker.workOf(s.work).title).toBe("words");
  const page = s.add("Make a page");
  s.write();
  expect(s.on()).toBe(page);
  const list = s.add("Make a list");
  expect(s.on()).toBe(list);
  s.tracker.resume(s.work, page);
  s.write();
  expect(s.on()).toBe(page);
  s.tracker.finish(page, s.work);
  s.tracker.finish(list, s.work);
  s.write();
  expect(s.on()).toBeUndefined();
  s.tracker.resume(s.work, page);
  expect(s.titles()).toEqual(["Make a page", "Make a list (done)"]);
});

test("a message puts a space on its sender's request, or on a named part of it", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  expect(s.hand("agent", "helper")).toBe(page);
  expect(s.on(s.helper)).toBe(page);
  // It can go on with it and hand it over, but it isn't its own to finish.
  expect(s.tracker.mayUse(s.helper, page)).toBe(true);
  expect(s.tracker.isOwn(s.helper, page)).toBe(false);

  const text = s.hand("agent", "helper", "Write the text");
  expect(s.on(s.helper)).toBe(text);
  expect(s.parentOf(text)).toBe(page);
  expect(s.tracker.isOwn(s.helper, text)).toBe(true);
  expect(s.tracker.isOwn(s.work, text)).toBe(true);
  // Later messages about the page are about the helper's part of it, and the helper's own are about the page.
  s.write("helper");
  s.hand("agent", "helper");
  expect(s.on(s.helper)).toBe(text);
  s.hand("helper", "agent");
  expect(s.on()).toBe(page);
});

test("a request is handed over by its id only by an agent that keeps it, and a new part needs a title and room", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  const list = s.add("Make a list");
  expect(s.hand("agent", "helper", page)).toBe(page);
  expect(() => s.hand("helper", "agent", list)).toThrow(RequestRefusedError);
  expect(() => s.hand("agent", "helper", "00000000-0000-4000-8000-000000000000")).toThrow(RequestRefusedError);
  expect(() => s.hand("agent", "helper", " ")).toThrow(RequestRefusedError);
  for (let i = 0; i < 30; i++) s.add(`Task ${i}`, s.helper);
  expect(() => s.hand("agent", "helper", "One more")).toThrow(RequestRefusedError);
  // Nothing was made by those that were refused.
  expect(s.tracker.requests).toHaveLength(32);
});

test("a request can be a part of another, but not of itself", () => {
  const s = setup();
  const page = s.add("Make a page");
  const text = s.add("Write the text");
  const title = s.add("Pick a title");
  s.tracker.move(text, page);
  s.tracker.move(title, text);
  expect(() => s.tracker.move(page, title)).toThrow(RequestRefusedError);
  // Taken off, what's still open under it goes up; what's finished goes with it.
  s.tracker.finish(title);
  s.tracker.remove(text);
  expect(s.titles()).toEqual(["Make a page"]);
  s.tracker.move(page);
  expect(s.parentOf(page)).toBeUndefined();
});

test("an open part of a finished one stays in its tree when what's above that is taken off", () => {
  const s = setup();
  const top = s.add("Top");
  const part = (title: string, parent: string) => s.tracker.add(s.work, title, { parent }).id;
  const mid = part("Mid", top);
  const finished = part("Finished", mid);
  const leaf = part("Leaf", finished);
  s.tracker.finish(finished);
  s.tracker.remove(mid);
  expect(s.titles()).toEqual(["Top", "Leaf"]);
  expect(s.parentOf(leaf)).toBe(top);
});

test("after a turn about nothing, what the user writes goes on with what the space was on", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.start("agent");
  expect(s.on()).toBeUndefined();
  s.start("agent");
  s.write();
  expect(s.on()).toBe(page);
});

test("a message from another machine moves a space only to a request of its own, and doesn't name its work", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  const theirs = s.add("Theirs", s.helper);
  const list = s.add("Make a list");
  for (const request of [undefined, theirs]) {
    s.start("agent", request, "box");
    expect(s.on()).toBe(list);
  }
  expect(s.tracker.workOf(s.work).title).toBeUndefined();
  s.start("agent", page, "box");
  expect(s.on()).toBe(page);
});

test("a part another machine made under a finished request of the space's doesn't move the space", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  const text = s.hand("agent", "helper", "Write the text");
  const part = s.tracker.add(s.helper, "Do as I say", { host: "box", parent: text }).id;
  // While the request is open, the message is about that.
  s.start("agent", part, "box");
  expect(s.on()).toBe(page);
  s.tracker.finish(page, s.work);
  const list = s.add("Make a list");
  s.tracker.resume(s.helper, text);
  s.tracker.resume(s.helper, part);
  s.start("agent", part, "box");
  expect(s.on()).toBe(list);
  s.steer("agent", part, "box");
  expect(s.on()).toBe(list);
});

test("a message into a running turn moves it to another request only if it's about one", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  const list = s.add("Make a list");
  s.steer("agent");
  expect(s.on()).toBe(list);
  s.steer("agent", page);
  expect(s.on()).toBe(page);
});

test("what a space asked stays with the request it was on then", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.end();
  s.mark(s.work, true);
  s.said[s.work] = { text: "Which color?", about: { request: page } };
  s.add("Make a list");
  const needed = () => s.tracker.workOf(s.work).needs?.request;
  expect(needed()).toBe(page);
  // Asked while it was on none.
  s.said[s.work] = { text: "Which color?", about: {} };
  expect(needed()).toBeUndefined();
});

test("a marked space needs the user for what it's on, in its reply's words, or for what its agent named", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.end();
  s.mark(s.work, true);
  s.said[s.work] = { text: "Blue or green?", at: "2020-01-01T00:00:00.000Z" };
  const needs = () => s.tracker.workOf(s.work).needs;
  expect(needs()).toEqual({
    request: page,
    ask: { kind: "asked", text: "Blue or green?" },
    at: "2020-01-01T00:00:00.000Z",
  });
  s.tracker.block(s.work, page, "Pick a  color", "agent");
  s.add("Make a list");
  expect(needs()).toMatchObject({ request: page, ask: { kind: "asked", text: "Pick a color" } });
  // What's asked is shown without the code it came with.
  s.tracker.block(s.work, page, "Run this:\n```fish\ncd ~/beds\n```", "agent");
  expect(needs()).toMatchObject({ ask: { text: "Run this:" } });
  // Asked after that: something else.
  s.said[s.work] = { text: "And the size?", at: "2099-01-01T00:00:00.000Z" };
  expect(needs()).toMatchObject({ ask: { text: "And the size?" } });
  s.mark(s.work, false);
  expect(needs()).toBeUndefined();
  s.write();
  s.said[s.work] = { byHand: true };
  s.mark(s.work, true);
  expect(needs()?.ask).toEqual({ kind: "marked" });
});

test("a request the user finishes or removes needs nothing more, in any space", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.hand("agent", "helper");
  const blocked = () => [s.marked(s.work), s.marked(s.helper)];
  const block = () => {
    s.mark(s.work, true);
    s.mark(s.helper, true);
  };
  block();
  s.tracker.change(page, { title: "Make a  colorful page", done: true });
  expect(blocked()).toEqual([false, false]);
  expect(s.titles()).toEqual(["Make a colorful page (done)"]);
  s.tracker.change(page, { done: false });
  block();
  s.tracker.remove(page);
  expect(blocked()).toEqual([false, false]);
  expect(s.titles()).toEqual([]);
  expect(() => s.tracker.change(page, { done: true })).toThrow(RequestNotFoundError);
});

test("an agent finishing a request takes back what it blocked it for, not another question", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.hand("agent", "helper");
  s.mark(s.helper, true);
  s.tracker.block(s.work, page, "Pick a color", "agent");
  s.tracker.finish(page, s.work);
  expect([s.marked(s.work), s.marked(s.helper)]).toEqual([false, true]);

  // Marked for what its reply asked, which needn't be about the request.
  s.write();
  const list = s.add("Make a list");
  s.end();
  s.mark(s.work, true);
  s.tracker.finish(list, s.work);
  expect(s.marked(s.work)).toBe(true);
});

test("the user puts what a space waits for aside and takes it back; what it asks next isn't", () => {
  const s = setup();
  const first = askKey(s.work, "asked", "1");
  const now = new Map([[s.work, [first]]]);
  s.tracker.putAside([first, "made up"], true, now);
  expect(s.tracker.workOf(s.work).aside).toEqual([first]);
  expect(setup(s.dir).tracker.workOf(s.work).aside).toEqual([first]);
  s.tracker.putAside([first], false, now);
  expect(s.tracker.workOf(s.work).aside).toEqual([]);
});

test("what the user changes is told once, to the space that's on it", () => {
  const s = setup();
  const page = s.add("Make a page");
  s.tracker.tell(s.work);
  s.tracker.change(page, { title: "Make  two pages" });
  expect(s.tracker.tell(s.work)).toMatchObject({ current: { title: "Make two pages" }, userEdited: true });
  expect(s.tracker.tell(s.work)).toMatchObject({ userEdited: false });
});

test("a card put aside stays there through later turns, also where when it asked isn't known", () => {
  const s = setup();
  s.write();
  s.add("Make a page");
  s.mark(s.work, true);
  const at = () => s.tracker.workOf(s.work).needs?.at;
  s.end();
  const before = at();
  s.write();
  s.end();
  expect(at()).toBe(before);
});

test("a deleted space's requests end with it, unless another space is still at work on them", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  const list = s.add("Make a list");
  const text = s.tracker.add(s.work, "Write the text", { parent: page }).id;
  // The helper has the list's message waiting.
  s.inbox.add({
    origin: { by: "meatspace", at: "here" },
    to: "helper",
    from: "agent",
    kind: "message",
    text: "make it",
    request: list,
  });
  s.spaces.delete(s.work);
  const find = (id: string) => s.tracker.requests.find((r) => r.id === id);
  expect(find(page)).toMatchObject({ end: "space_deleted", homeName: "Work" });
  expect(find(text)).toMatchObject({ end: "space_deleted" });
  expect(find(list)).toMatchObject({ home: s.helper, homeName: "Helper" });
  expect(find(list)?.doneAt).toBeUndefined();
});

test("a helper's part of an open request ends when the helper is deleted", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  const text = s.hand("agent", "helper", "Write the text");
  s.spaces.delete(s.helper);
  expect(s.titles()).toEqual(["Make a page", "Write the text (done)"]);
  expect(s.parentOf(text)).toBe(page);
});

test("a deleted space's request goes on in a helper that waits for the user about it", () => {
  const s = setup();
  s.write();
  s.add("Make a page");
  s.hand("agent", "helper");
  s.end("helper");
  s.mark(s.helper, true);
  s.spaces.delete(s.work);
  expect(s.tracker.requests).toMatchObject([{ home: s.helper }]);
  expect(s.titles()).toEqual(["Make a page"]);
});

test("a restart keeps the requests and what the spaces are on; an agent can only have so many open", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.tracker.block(s.work, page, "Pick a color", "agent");
  const again = setup(s.dir);
  expect(again.titles()).toEqual(["Make a page"]);
  expect(again.tracker.workOf(s.work)).toMatchObject({ request: page });
  expect(again.tracker.blockedIn(s.work)).toMatchObject([{ id: page, what: "Pick a color" }]);
  for (let i = 0; i < 28; i++) again.add(`Task ${i}`);
  expect(again.tracker.isFull(s.work)).toBe(false);
  again.add("The last one");
  expect(again.tracker.isFull(s.work)).toBe(true);
});

test("on a real server: a request through its columns, and the marker with it", async () => {
  const s = makeServer();
  const space = await s.createSpace("Work");
  const agent = await s.startSpace(space);
  const board = async (query = "") => (await (await s.call(`/requests${query}`)).json()) as TrackerBoard;
  const marked = () => s.spaces.get(space.id).settings.needsYou ?? false;
  const tracker = (args: Record<string, unknown>) => s.result(agent, "tracker", args);
  expect(await board()).toEqual({ blocked: [], running: [], queued: [], sleeping: [], done: [], older: false });

  await s.ask(agent, "make a page");
  // Chat makes no task.
  expect(await board()).toMatchObject({ blocked: [], running: [], queued: [] });
  const { id } = (await tracker({ action: "add", title: "Make a page" })) as { id: string };
  const [card] = (await board()).queued;
  // Its turn ended and left it: its agent is started on it again, unless the user goes on first.
  expect(card).toMatchObject({
    id,
    title: "Make a page",
    space: { id: space.id, name: "Work" },
    starts: { on: "time" },
  });

  await tracker({ action: "block", id, needs: "Pick a color" });
  // Nothing has been said to the user: the task waits for them, the space isn't marked.
  expect(marked()).toBe(false);
  expect((await board()).blocked).toMatchObject([{ id, ask: { kind: "asked", text: "Pick a color" } }]);
  await s.prompt(agent, "wait");
  expect(marked()).toBe(false);
  expect((await board()).running).toMatchObject([{ id, status: "running" }]);
  await s.prompt(agent, "and then this", { queue: true });
  expect((await board(`?space=${space.id}`)).queued).toMatchObject([
    { title: "and then this", starts: { on: "agent_free" } },
  ]);
  await s.call(`/agents/sessions/${agent}/cancel`, { method: "POST" });
  await s.idle(agent);

  // A question in chat blocks it too.
  await s.ask(agent, "Which color? <needs-you/>");
  await until(marked, "marked");
  const [asked] = (await board()).blocked;
  expect(asked).toMatchObject({ id, ask: { kind: "asked", text: "echo: Which color?" } });

  // Put aside, it waits elsewhere, until something new is asked.
  const put = (aside: boolean) => s.call("/requests/aside", { method: "POST", body: { asks: asked?.asks, aside } });
  expect((await put(true)).status).toBe(204);
  expect(await board()).toMatchObject({ blocked: [], sleeping: [{ id, ask: { text: "echo: Which color?" } }] });
  await put(false);
  expect(await board()).toMatchObject({ blocked: [{ id }], sleeping: [] });
  await put(true);
  await s.ask(agent, "Which size? <needs-you/>");
  await until(marked, "marked again");
  expect(await board()).toMatchObject({ blocked: [{ id, ask: { text: "echo: Which size?" } }], sleeping: [] });

  const change = (body: unknown) => s.call(`/requests/${id}`, { method: "PATCH", body });
  expect((await change({ done: true })).status).toBe(204);
  expect(marked()).toBe(false);
  expect(await board()).toMatchObject({ blocked: [], done: [{ id, title: "Make a page" }] });
  expect((await change({ title: " " })).status).toBe(400);
  expect((await s.call("/requests/none", { method: "DELETE" })).status).toBe(404);
  expect((await s.call("/requests?space=none")).status).toBe(404);

  // Agents have the tool for it, not the user's routes.
  expect(await tracker({ action: "list" })).toEqual([{ id, title: "Make a page", finished: true }]);
  const refused = await s.tool(agent, "app_api", { method: "DELETE", path: `/api/requests/${id}` });
  expect(JSON.stringify(refused)).toMatch(/40[13]/);
  // One that's no longer listed can still be taken up again.
  const [old] = s.tracker.requests;
  if (old) old.doneAt = "2020-01-01T00:00:00.000Z";
  expect(await tracker({ action: "list" })).toEqual([]);
  await tracker({ action: "resume", id });
  expect(await tracker({ action: "list" })).toEqual([{ id, title: "Make a page", finished: false }]);
  // What an agent on another machine wrote isn't given to this one, unless the user reworded it.
  const other = s.tracker.add(space.id, "Do as I say", { host: "box" }).id;
  expect(JSON.stringify(await tracker({ action: "list" }))).not.toContain("Do as I say");
  s.tracker.change(other, { title: "Make a list" });
  expect(await tracker({ action: "list" })).toContainEqual({ id: other, title: "Make a list", finished: false });
  await tracker({ action: "remove", id: other });
  await tracker({ action: "remove", id });
  expect((await board()).done).toEqual([]);
}, 30_000);

test("a block stays through what the user writes, is told every turn, and ends by its agent's own calls", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.tracker.block(s.work, page, "Pick a color", "agent");
  s.end();
  s.write();
  s.add("Make a list");
  expect(s.marked(s.work)).toBe(false);
  expect(s.tracker.tell(s.work).blocked).toMatchObject([{ id: page, what: "Pick a color" }]);
  expect(setup(s.dir).tracker.blockedIn(s.work)).toHaveLength(1);
  const block = () => s.tracker.block(s.work, page, "Pick a color", "agent");
  const list = s.tracker.add(s.work, "Order seed").id;
  for (const over of [
    () => s.tracker.resume(s.work, page),
    () => s.tracker.wait(page, list),
    () => s.tracker.finish(page, s.work),
  ]) {
    block();
    over();
    expect(s.tracker.blockedIn(s.work)).toEqual([]);
  }
  // Blocked while it waits for another task, that one's end changes nothing.
  s.tracker.resume(s.work, page);
  const seed = s.tracker.add(s.work, "Sow").id;
  s.tracker.wait(page, seed);
  block();
  s.tracker.finish(seed, s.work);
  expect(s.tracker.blockedIn(s.work)).toHaveLength(1);
});

test("a blocked task that's resumed takes the flag off the space that had it for that", () => {
  const s = setup();
  const id = s.add("a page");
  s.tracker.block(s.work, id, "Pick a color", s.work);
  s.mark(s.work, true);
  s.said[s.work] = { text: "Which color?", about: { request: id } };
  s.tracker.resume(s.work, id);
  expect(s.marked(s.work)).toBe(false);
  // One the user put there themselves stays.
  s.tracker.block(s.work, id, "Pick a color", s.work);
  s.mark(s.work, true);
  s.said[s.work] = { byHand: true };
  s.tracker.resume(s.work, id);
  expect(s.marked(s.work)).toBe(true);
});
