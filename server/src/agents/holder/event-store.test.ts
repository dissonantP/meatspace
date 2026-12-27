import { expect, test } from "vitest";
import { EventStore } from "./event-store";
import type { SessionHappening } from "./protocol";

const gone = (reason: string): SessionHappening => ({ type: "gone", reason });

test("numbers each session's events from 1, and holds them until they're confirmed", () => {
  const store = new EventStore();
  for (const session of ["a", "a", "b", "a"]) store.add(session, "x", gone("-"), true);
  store.confirm("a", 2);
  expect(store.deliverAll().map(({ session, n }) => [session, n])).toEqual([
    ["a", 3],
    ["b", 1],
  ]);
  store.confirm("a", 3);
  store.confirm("b", 1);
  store.confirm("nobody", 5);
  expect(store.size()).toEqual({ bytes: 0, events: 0 });
  // The numbers go on.
  expect(store.add("a", "x", gone("-"), true).n).toBe(4);
  expect(store.last("a")).toBe(4);
  expect(store.last("nobody")).toBe(0);
});

test("says when it holds more than ever, at each doubling, without what the events hold", () => {
  const lines: string[] = [];
  const store = new EventStore((line) => lines.push(line));
  for (let i = 0; i < 5; i++) store.add("a", "x", gone("secret".repeat(100_000)), true);
  expect(lines).toHaveLength(2);
  expect(lines.join()).not.toContain("secret");
  store.confirm("a", 5);
  store.add("a", "x", gone("secret".repeat(300_000)), true);
  expect(lines).toHaveLength(2);
});

test("a server's events that it doesn't confirm are dropped over a limit, updates only, and none it wasn't given", () => {
  const update = (text: string): SessionHappening => ({
    type: "update",
    update: { sessionId: "a", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
  });
  const store = new EventStore(() => undefined, 10_000);
  store.add("a", "x", gone("first"), true);
  for (let i = 0; i < 12; i++) store.add("a", "x", update("-".repeat(1000)), true);
  expect(store.size().bytes).toBeLessThan(10_000);
  const [first, second] = store.deliverAll();
  expect(first).toMatchObject({ n: 1, type: "gone" });
  expect(second?.n).toBeGreaterThan(2);
  for (let i = 0; i < 20; i++) store.add("a", "x", update("-".repeat(1000)), false);
  expect(store.undelivered).toBeGreaterThan(20_000);
  expect(
    store
      .deliverAll()
      .slice(-20)
      .map((e) => e.type),
  ).toEqual(Array(20).fill("update"));
  expect(store.undelivered).toBe(0);
});
