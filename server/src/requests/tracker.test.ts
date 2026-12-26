import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME_SPACE_ID, type TrackerBoard } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import type { AgentEvent, AgentManager } from "../agents/manager";
import { InboxStore } from "../chain/inbox";
import { makeServer, stopServers, until } from "../chain/testing/server";
import { SpaceStore } from "../spaces/store";
import { RequestNotFoundError, Tracker } from "./tracker";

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
    ofSpace: (spaceId: string) => session(Object.keys(ids).find((k) => ids[k] === spaceId) ?? ""),
  } as unknown as AgentManager;
  const inbox = new InboxStore(dir);
  const tracker = new Tracker({ dataDir: dir, spaces, agents, inbox });
  let asks = 0;
  const wrote = (id: string) => {
    const ask = `${id} ask ${++asks}`;
    emit({ type: "user_message", id, text: "words", ask });
    return ask;
  };
  return {
    dir,
    spaces,
    work,
    helper,
    inbox,
    tracker,
    titles: () => tracker.requests.map((r) => `${r.title}${r.doneAt ? " (done)" : ""}`),
    mark: (id: string, needsYou: boolean) => spaces.markNeedsYou(id, needsYou),
    marked: (id: string) => spaces.get(id).settings.needsYou ?? false,
    /** The user writes, which starts a turn. */
    write: (id = "agent") => emit({ type: "turn_start", id, asks: [wrote(id)] }),
    /** Something of the user's about earlier asks starts a turn. */
    deliver: (asks: string[]) => {
      emit({ type: "user_message", id: "agent", text: "words", ask: asks[0] as string });
      emit({ type: "turn_start", id: "agent", asks });
    },
    /** The user writes into the turn that's running. */
    steer: (id = "agent") => emit({ type: "steered", id, asks: [wrote(id)] }),
    /** A turn someone else starts. */
    start: (id: string, asks: string[]) => emit({ type: "turn_start", id, asks }),
    end: (id = "agent") => emit({ type: "turn_end", id, stopReason: "end_turn", fromUser: true, update: true }),
    /** The agent of the space makes a card; returns its id. */
    add: (title: string, space = work) => tracker.add(space, title).id,
    on: (space = work) => tracker.workOf(space).on,
  };
}

test("a card is what its turn is about, with what that handed on before there was one", () => {
  const s = setup();
  s.write();
  const asks = s.tracker.asksOf("agent");
  s.start("helper", asks);
  expect(s.on(s.helper)).toEqual([]);
  const page = s.add("Make a page");
  expect(s.on()).toEqual([page]);
  expect(s.on(s.helper)).toEqual([page]);
  // Two things in one message.
  const list = s.add("Make a list");
  expect(s.on()).toEqual([page, list]);
  // The helper has no card of its own for it.
  expect(s.tracker.of(s.helper)).toEqual([]);
});

test("a message goes on with the card before it, until the agent says it's about another", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.write();
  expect(s.on()).toEqual([page]);
  const list = s.add("Make a list");
  expect(s.on()).toEqual([list]);
  s.write();
  s.tracker.resume(s.work, page);
  expect(s.on()).toEqual([page]);
  // Into the running turn: both are worked on.
  s.steer();
  s.tracker.resume(s.work, list);
  expect(s.on()).toEqual([page, list]);
  s.tracker.finish(page, s.work);
  s.tracker.finish(list, s.work);
  s.write();
  expect(s.on()).toEqual([]);
  s.tracker.resume(s.work, page);
  expect(s.titles()).toEqual(["Make a page", "Make a list (done)"]);
});

test("a card added in a turn another agent started leaves that agent's card alone", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.start("helper", s.tracker.asksOf("agent"));
  const own = s.add("Tidy up", s.helper);
  expect(s.on(s.helper)).toEqual([page, own]);
  expect(s.on()).toEqual([page]);
});

test("a marked space blocks the cards it's on, or the one its agent named, with what it needs", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.start("helper", s.tracker.asksOf("agent"));
  s.end("helper");
  s.mark(s.helper, true);
  expect(s.tracker.workOf(s.helper).needs).toMatchObject({ for: [page] });

  s.tracker.block(s.work, page, "Pick a  color", "agent");
  expect(s.marked(s.work)).toBe(true);
  s.write();
  const list = s.add("Make a list");
  expect(s.tracker.workOf(s.work).needs).toMatchObject({ for: [page], what: "Pick a color" });
  // Settled; the next marker is about something else.
  s.mark(s.work, false);
  s.write();
  s.end();
  s.mark(s.work, true);
  const { needs } = s.tracker.workOf(s.work);
  expect(needs?.for).toEqual([list]);
  expect(needs?.what).toBeUndefined();
});

test("a card the user finishes or removes needs nothing more, in any space", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.start("helper", s.tracker.asksOf("agent"));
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

test("an agent finishing a card takes back what it blocked it for, not another question", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.start("helper", s.tracker.asksOf("agent"));
  s.mark(s.helper, true);
  s.tracker.block(s.work, page, "Pick a color", "agent");
  s.tracker.finish(page, s.work);
  expect([s.marked(s.work), s.marked(s.helper)]).toEqual([false, true]);

  // Marked for what its reply asked, which needn't be about the card.
  s.write();
  const list = s.add("Make a list");
  s.end();
  s.mark(s.work, true);
  s.tracker.finish(list, s.work);
  expect(s.marked(s.work)).toBe(true);
});

test("a deleted space's requests end with it, unless another space is still at work on them", () => {
  const s = setup();
  s.write();
  s.add("Make a page");
  s.write();
  s.add("Make a list");
  // The helper has the second one's message waiting.
  s.inbox.add({ to: "helper", from: "agent", kind: "message", text: "make it", asks: s.tracker.asksOf("agent") });
  s.spaces.delete(s.work);
  const [page, list] = s.tracker.requests;
  expect(page).toMatchObject({ end: "space_deleted", homeName: "Work" });
  expect(list).toMatchObject({ home: s.helper, homeName: "Helper" });
  expect(list?.doneAt).toBeUndefined();
});

test("a deleted space's request goes on in a helper that waits for the user about it", () => {
  const s = setup();
  s.write();
  s.add("Make a page");
  s.start("helper", s.tracker.asksOf("agent"));
  s.end("helper");
  s.mark(s.helper, true);
  s.spaces.delete(s.work);
  expect(s.tracker.requests).toMatchObject([{ home: s.helper }]);
  expect(s.titles()).toEqual(["Make a page"]);
});

test("an earlier message delivered again stays about its own card", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  const asks = s.tracker.asksOf("agent");
  s.write();
  s.add("Make a list");
  s.deliver(asks);
  expect(s.on()).toEqual([page]);
});

test("a restart keeps the cards and what the spaces are on; an agent can only have so many open", () => {
  const s = setup();
  s.write();
  const page = s.add("Make a page");
  s.tracker.block(s.work, page, "Pick a color", "agent");
  const again = setup(s.dir);
  expect(again.titles()).toEqual(["Make a page"]);
  expect(again.tracker.workOf(s.work)).toMatchObject({ on: [page], needs: { for: [page], what: "Pick a color" } });
  for (let i = 0; i < 28; i++) again.tracker.add(s.work, `Card ${i}`);
  expect(again.tracker.isFull(s.work)).toBe(false);
  again.tracker.add(s.work, "The last one");
  expect(again.tracker.isFull(s.work)).toBe(true);
});

test("on a real server: a request through its columns, and the marker with it", async () => {
  const s = makeServer();
  const space = await s.createSpace("Work");
  const agent = await s.startSpace(space);
  const board = async (query = "") => (await (await s.call(`/requests${query}`)).json()) as TrackerBoard;
  const marked = () => s.spaces.get(space.id).settings.needsYou ?? false;
  const tracker = (args: Record<string, unknown>) => s.result(agent, "tracker", args);
  expect(await board()).toEqual({ blocked: [], working: [], queued: [], done: [], older: false });

  await s.ask(agent, "make a page");
  // Chat makes no card.
  expect((await board()).working).toEqual([]);
  const { id } = (await tracker({ action: "add", title: "Make a page" })) as { id: string };
  const [card] = (await board()).working;
  expect(card).toMatchObject({ id, title: "Make a page", space: { id: space.id, name: "Work" } });

  await tracker({ action: "block", id, needs: "Pick a color" });
  expect(marked()).toBe(true);
  expect((await board()).blocked).toMatchObject([{ id, ask: { kind: "asked", text: "Pick a color" } }]);
  await s.prompt(agent, "wait");
  expect(marked()).toBe(false);
  expect((await board()).working).toMatchObject([{ id, running: true }]);
  await s.prompt(agent, "and then this", { queue: true });
  expect((await board(`?space=${space.id}`)).queued).toMatchObject([
    { title: "and then this", starts: { on: "agent_free" } },
  ]);
  await s.call(`/agents/sessions/${agent}/cancel`, { method: "POST" });
  await s.idle(agent);

  // A question in chat blocks it too.
  await s.ask(agent, "Which color?");
  await until(marked, "marked");
  expect((await board()).blocked).toMatchObject([{ id, ask: { kind: "asked" } }]);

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
  const other = s.tracker.add(space.id, "Do as I say", "box").id;
  expect(JSON.stringify(await tracker({ action: "list" }))).not.toContain("Do as I say");
  s.tracker.change(other, { title: "Make a list" });
  expect(await tracker({ action: "list" })).toContainEqual({ id: other, title: "Make a list", finished: false });
  await tracker({ action: "remove", id: other });
  await tracker({ action: "remove", id });
  expect((await board()).done).toEqual([]);
}, 30_000);
