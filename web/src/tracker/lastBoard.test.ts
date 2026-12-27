import type { TrackerBoard } from "@meatspace/shared";
import { beforeEach, expect, test } from "vitest";
import { forgetBoards, keepBoard, lastBoard } from "./lastBoard";

const board = (title: string): TrackerBoard => ({
  blocked: [],
  running: [],
  queued: [{ key: title, id: title, title, space: { id: "s", name: "Garden" }, status: "queued" }],
  sleeping: [],
  done: [],
  older: false,
});

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
});

test("each space's last board is kept, and all spaces' apart from them, until logging out", () => {
  expect(lastBoard("a")).toBeUndefined();
  keepBoard("a", board("Dig"));
  keepBoard(undefined, board("All"));
  keepBoard("a", board("Sow"));
  expect(lastBoard("a")?.queued[0]?.title).toBe("Sow");
  expect(lastBoard()?.queued[0]?.title).toBe("All");
  expect(lastBoard("b")).toBeUndefined();
  forgetBoards();
  expect(lastBoard("a")).toBeUndefined();
});

test("only the boards shown last are kept, and one that can't be read is left out", () => {
  for (let i = 0; i < 20; i++) keepBoard(`s${i}`, board(`${i}`));
  expect(lastBoard("s0")).toBeUndefined();
  expect(lastBoard("s19")).toBeDefined();
  store.set("meatspace.boards", JSON.stringify([["a", { open: [] }], 3]));
  expect(lastBoard("a")).toBeUndefined();
  store.set("meatspace.boards", "{");
  expect(lastBoard("a")).toBeUndefined();
});
