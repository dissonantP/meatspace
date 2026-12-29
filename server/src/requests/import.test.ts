import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME_SPACE_ID } from "@meatspace/shared";
import { expect, test } from "vitest";
import type { AgentManager } from "../agents/manager";
import { InboxStore } from "../chain/inbox";
import { chatOnly } from "../machines/levels";
import { NeedsYou } from "../spaces/needs-you";
import { SpaceStore } from "../spaces/store";
import { importOldTracker } from "./import";
import { RequestStore } from "./store";
import { Tracker } from "./tracker";

const at = "2026-03-04T12:00:00.000Z";

/** A config folder as Meatspace left it before task 462, with two spaces. */
function old() {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-import-"));
  const spaces = new SpaceStore(dir, () => ({}));
  const make = (name: string) => spaces.create({ parentId: HOME_SPACE_ID, name, settings: {} }).id;
  const work = make("Work");
  const helper = make("Helper");
  const write = (name: string, data: unknown) => writeFileSync(join(dir, name), JSON.stringify(data));
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
  const card = (id: string, more = {}) => ({ id, title: id, home: work, homeName: "Work", createdAt: at, ...more });
  write("requests.json", {
    requests: [card("page"), card("list"), card("old", { doneAt: at })],
    asks: {
      a1: { requests: ["page", "old"], at },
      a2: { requests: ["page", "list"], at },
      chat: { requests: [], at },
    },
    spaces: {
      [work]: { asks: ["a2"], startedAt: at, needs: { request: "page", what: "Pick a color", at } },
      [helper]: { asks: ["chat"] },
    },
  });
  const entry = { to: "agent", from: null, kind: "message", text: "hi", createdAt: at };
  write("inbox.json", [
    { ...entry, id: "e1", asks: ["a1"] },
    { ...entry, id: "e2", asks: ["chat"] },
    { ...entry, id: "e3" },
  ]);
  write("tasks.json", [{ id: "t1", name: "Check it", asks: ["a1"] }]);
  const mine = { id: "salt", text: "Buy salt", status: "next", fromUser: true };
  write("task-lists.json", {
    [work]: { entries: [{ id: "s1", text: "Chop", status: "now" }, mine], updatedAt: at, userEdited: true },
    gone: { entries: [mine] },
  });
  return { dir, spaces, work, helper, read, write };
}

test("cards, messages, schedules and what the user put on the lists above the message box carry over", () => {
  const { dir, spaces, work, helper, read } = old();
  importOldTracker(dir, spaces);
  const { data } = new RequestStore(dir);
  expect(data.requests.map((r) => r.id)).toEqual(["page", "list", "old", "salt"]);
  expect(data.requests[3]).toMatchObject({ title: "Buy salt", byUser: true, home: work, homeName: "Work" });
  expect(data.spaces[work]).toEqual({
    request: "list",
    startedAt: at,
    needs: { request: "page", what: "Pick a color", at },
    userEdits: 1,
  });
  expect(data.spaces[helper]).toEqual({});
  const inbox = new InboxStore(dir);
  expect(inbox.waiting("agent").map((e) => e.request)).toEqual(["page", undefined, undefined]);
  expect(read("tasks.json")).toEqual([{ id: "t1", name: "Check it", request: "page" }]);
  expect(existsSync(join(dir, "task-lists.json"))).toBe(false);
});

test("what an agent had on its list is kept where its space has no open card", () => {
  const { dir, spaces, helper, read, write } = old();
  const chop = { id: "s2", text: "Chop", status: "now", host: "box" };
  write("task-lists.json", { ...read("task-lists.json"), [helper]: { entries: [chop], updatedAt: at } });
  importOldTracker(dir, spaces);
  const kept = new RequestStore(dir).data.requests.filter((r) => r.home === helper);
  expect(kept).toEqual([{ id: "s2", title: "Chop", host: "box", home: helper, homeName: "Helper", createdAt: at }]);
});

test("what a space was blocked on before still says what, for the card it was", () => {
  const { dir, spaces, work } = old();
  spaces.markNeedsYou(work, true);
  importOldTracker(dir, spaces);
  const agents = { on: () => () => {}, get: () => undefined } as unknown as AgentManager;
  const needsYou = new NeedsYou(dir, spaces, agents, undefined, () => "Working on the rest.");
  const tracker = new Tracker({
    dataDir: dir,
    spaces,
    agents,
    inbox: new InboxStore(dir),
    needsYou,
    levels: chatOnly(),
  });
  expect(tracker.workOf(work).needs).toMatchObject({ request: "page", ask: { text: "Pick a color" }, at });
});

test("a block kept beside a mark that's gone isn't brought back", () => {
  const { dir, spaces, work } = old();
  importOldTracker(dir, spaces);
  const agents = { on: () => () => {}, get: () => undefined } as unknown as AgentManager;
  const needsYou = new NeedsYou(dir, spaces, agents);
  const inbox = new InboxStore(dir);
  const tracker = new Tracker({ dataDir: dir, spaces, agents, inbox, needsYou, levels: chatOnly() });
  expect(tracker.blockedIn(work)).toEqual([]);
});

test("it changes nothing the second time, and picks up where it was cut off", () => {
  const { dir, spaces, read, write } = old();
  const lists = read("task-lists.json");
  importOldTracker(dir, spaces);
  const files = () => ["requests.json", "inbox.json", "tasks.json"].map(read);
  const first = files();
  importOldTracker(dir, spaces);
  expect(files()).toEqual(first);
  // Cut off just before the lists' file was put away.
  write("task-lists.json", lists);
  importOldTracker(dir, spaces);
  expect(files()).toEqual(first);
});

test("a new Meatspace has nothing to carry over", () => {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-import-"));
  importOldTracker(dir, new SpaceStore(dir, () => ({})));
  expect(existsSync(join(dir, "requests.json"))).toBe(false);
});
