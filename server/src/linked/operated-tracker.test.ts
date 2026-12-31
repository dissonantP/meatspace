import type { TrackerBoard, TrackerCard } from "@meatspace/shared";
import { expect, test } from "vitest";
import type { StoredRequest } from "../requests/store";
import { type BoardOf, guardTracker, shownBoard, uncovered } from "./operated-tracker";

const task = (id: string, home: string, more: Partial<StoredRequest> = {}) =>
  ({ id, home, title: id, homeName: home, createdAt: "2026-01-01T00:00:00.000Z", ...more }) as StoredRequest;

const tasks = [
  task("plain", "shown"),
  task("closed", "hidden"),
  task("theirs", "shown", { link: "l2" }),
  task("removed", "shown", { link: "gone" }),
  task("parent", "shown"),
  task("part", "hidden", { parent: "parent" }),
];

const of: BoardOf = {
  shows: (space) => space === "shown",
  requests: tasks,
  anothers: (link) => link === "l2",
  anotherTurn: (space) => space === "busy",
  anotherMessage: (id) => id === "linked.l2.1",
  anotherSchedule: (id) => id === "their-schedule",
};

const change = (guard: "change-task" | "remove-task", request: string) => () =>
  guardTracker(guard, of, { request }, null, {});

test("only a shown space's tasks are read, added and put aside", () => {
  const board = (space: string | null) => () => guardTracker("board", of, {}, space, undefined);
  expect(board("shown")).not.toThrow();
  expect(board("hidden")).toThrow("isn't open");
  expect(board(null)).toThrow("isn't open");
  const add = (space: string) => () => guardTracker("add-task", of, {}, null, { space, title: "x" });
  expect(add("shown")).not.toThrow();
  expect(add("hidden")).toThrow("isn't open");
  const aside =
    (...asks: string[]) =>
    () =>
      guardTracker("aside", of, {}, null, { asks, aside: true });
  expect(aside("shown|asked|1")).not.toThrow();
  expect(aside("shown|asked|1", "hidden|asked|1")).toThrow("isn't open");
});

test("a task is changed or removed only if it, and for removing all its parts, is shown", () => {
  expect(change("change-task", "plain")).not.toThrow();
  expect(change("change-task", "removed")).not.toThrow();
  expect(change("change-task", "parent")).not.toThrow();
  expect(change("change-task", "closed")).toThrow("isn't open");
  expect(change("change-task", "theirs")).toThrow("no longer there");
  expect(change("change-task", "none")).toThrow("no longer there");
  expect(change("remove-task", "plain")).not.toThrow();
  expect(change("remove-task", "parent")).toThrow("remove it there");
});

const card = (key: string, space: string, more: Partial<TrackerCard> = {}): TrackerCard => ({
  key,
  space: { id: space, name: space },
  status: "blocked",
  title: key,
  ...more,
});
const request = (id: string, space = "shown", more: Partial<TrackerCard> = {}) => card(id, space, { id, ...more });
const boardOf = (...blocked: TrackerCard[]): TrackerBoard => ({
  blocked,
  running: [],
  queued: [],
  sleeping: [],
  done: [],
  older: false,
});
const shown = (...cards: TrackerCard[]) => shownBoard(boardOf(...cards), of).blocked;

test("cards of spaces that aren't shown, and another link's words, are left out", () => {
  const cards = [
    request("plain"),
    request("closed", "hidden"),
    request("theirs"),
    request("removed"),
    card("entry:linked.l2.1", "shown", { message: { id: "linked.l2.1", text: "secret" } }),
    card("schedule:their-schedule", "shown", { schedule: "their-schedule" }),
  ];
  expect(shown(...cards).map((c) => c.key)).toEqual(["plain", "removed"]);
});

test("a shown card says nothing of what goes on in spaces that aren't", () => {
  const [only] = shown(
    request("parent", "shown", {
      opens: "hidden",
      ask: { kind: "permission", text: "rm -rf secret" },
      asks: ["hidden|permission|1", "shown|asked|1"],
      by: [
        { id: "hidden", name: "Secret" },
        { id: "shown", name: "shown" },
      ],
      starts: { on: "task_done", task: "closed" },
      subtasks: [request("part", "hidden")],
    }),
  );
  expect(JSON.stringify(only)).not.toMatch(/hidden|secret|closed/i);
  expect(only).toMatchObject({ ask: { kind: "permission" }, asks: ["shown|asked|1"] });
});

test("nor what a turn with another link asks or was told, or what an agent said last", () => {
  const [turn, left, waits] = shown(
    card("space:busy", "shown", { opens: "shown", ask: { kind: "question", text: "Which?" } }),
    request("plain", "shown", { ask: { kind: "left", text: "I told them the secret" } }),
    request("removed", "shown", { starts: { on: "task_done", task: "plain" } }),
  );
  expect(turn).toMatchObject({ title: "space:busy", ask: { text: "Which?" } });
  expect(left?.ask).toEqual({ kind: "left" });
  expect(waits?.starts?.task).toBe("plain");
  const busy: BoardOf = { ...of, shows: () => true };
  const [other] = shownBoard(
    boardOf(card("space:busy", "busy", { ask: { kind: "question", text: "Which?" } })),
    busy,
  ).blocked;
  expect(other?.title).toBeUndefined();
  expect(other?.ask).toEqual({ kind: "question" });
});

test("on all spaces' board a shown part of a hidden task is listed by itself, an old finished one only if asked", () => {
  const long = "2020-01-01T00:00:00.000Z";
  const old = card("old", "shown", { status: "done", doneAt: long });
  const board: TrackerBoard = {
    blocked: [],
    running: [
      card("top", "hidden", {
        status: "running",
        title: "not shown",
        subtasks: [
          card("part", "shown", { status: "queued" }),
          old,
          card("deep", "hidden", { subtasks: [card("deeper", "shown")] }),
        ],
      }),
    ],
    queued: [],
    sleeping: [],
    done: [card("mine", "shown", { status: "done", doneAt: "2021-01-01T00:00:00.000Z" })],
    older: true,
  };
  const keys = (older: boolean) => {
    const { blocked, queued, done, running } = uncovered(board, of, older);
    return [blocked, running, queued, done].map((list) => list.map((c) => c.key));
  };
  expect(keys(false)).toEqual([["deeper"], [], ["part"], []]);
  expect(keys(true)).toEqual([["deeper"], [], ["part"], ["old", "mine"]]);
  expect(uncovered(board, of, false).older).toBe(true);
  expect(JSON.stringify(uncovered(board, of, true))).not.toContain("not shown");
});

test("that a hidden space has old finished tasks isn't said", () => {
  const hidden = card("old", "hidden", { status: "done", doneAt: "2020-01-01T00:00:00.000Z" });
  const board = { blocked: [], running: [], queued: [], sleeping: [], done: [hidden], older: true };
  expect(uncovered(board, of, false).older).toBe(false);
});

test("all spaces' tasks are read over a link without naming a space", () => {
  expect(() => guardTracker("boards", of, {}, null, undefined)).not.toThrow();
});
