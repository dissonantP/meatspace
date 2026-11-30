import { beforeEach, expect, test } from "vitest";
import { loadDraftFiles, loadDraftText, saveDraftFiles, saveDraftText } from "./drafts";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
});

test("a draft is kept per space under the meatspace prefix", () => {
  saveDraftText("a", "hello");
  saveDraftText("b", "other");
  expect(loadDraftText("a")).toBe("hello");
  expect(loadDraftText("b")).toBe("other");
  expect(loadDraftText("c")).toBe("");
  expect([...store.keys()].every((k) => k.startsWith("meatspace."))).toBe(true);
});

test("an empty or blank draft is forgotten", () => {
  saveDraftText("a", "hello");
  saveDraftText("a", "");
  expect(store.size).toBe(0);
  saveDraftText("a", "  \n");
  expect(store.size).toBe(0);
});

test("only attached files already saved in the space are kept", () => {
  saveDraftFiles("a", [
    { key: 1, name: "x.png", path: "/s/.attachments/x.png" },
    { key: 2, name: "up.png" },
  ]);
  expect(loadDraftFiles<{ key: number; path?: string }>("a").map((f) => f.key)).toEqual([1]);
  saveDraftFiles("a", [{ path: undefined }]);
  expect(store.size).toBe(0);
  expect(loadDraftFiles("a")).toEqual([]);
});

test("garbage in storage reads as no draft", () => {
  store.set("meatspace.draft.files.a", "{nope");
  expect(loadDraftFiles("a")).toEqual([]);
});
