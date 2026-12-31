import type { TrackerBoard, TrackerCard } from "@meatspace/shared";
import { expect, test } from "vitest";
import { mergeBoards } from "./mergeBoards";
import { linkedBoard } from "./where";

const card = (key: string, since: string): TrackerCard => ({
  key,
  id: key,
  space: { id: "s", name: "S" },
  status: "blocked",
  since,
});

const board = (...blocked: TrackerCard[]): TrackerBoard => ({
  blocked,
  running: [],
  queued: [],
  sleeping: [],
  done: [],
  older: false,
});

test("linked cards are among own ones by time, known by both ids and marked with the link's name", () => {
  const theirs = linkedBoard("l1", board(card("same", "2026-01-02")), "server");
  const all = mergeBoards(board(card("same", "2026-01-03"), card("own", "2026-01-01")), [theirs]);
  expect(all.blocked.map((c) => c.key)).toEqual(["own", "l1~same", "same"]);
  expect(all.blocked[1]).toMatchObject({ id: "l1~same", space: { id: "l1~s", name: "S", on: "server" } });
});
