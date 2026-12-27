import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActivityEvent } from "@meatspace/shared";
import { expect, test, vi } from "vitest";
import { ActivityLog, summarize } from "./log";

const dir = () => mkdtempSync(join(tmpdir(), "meatspace-activity-"));
const payloads = (events: ActivityEvent[]) => events.map(({ v: _, ts: __, pos: ___, ...rest }) => rest);

test("writes events in order with per-session seqs, and resumes them after a restart", () => {
  const config = dir();
  const log = new ActivityLog(config);
  log.record("a", { type: "prompt", text: "one" });
  log.record("b", { type: "prompt", text: "other" });
  log.record("a", { type: "turn_end", stopReason: "end_turn" });

  const again = new ActivityLog(config);
  again.record("a", { type: "prompt", text: "two" });
  expect(payloads(again.read("a", 0, 10).events)).toEqual([
    { sessionId: "a", seq: 1, type: "prompt", text: "one" },
    { sessionId: "a", seq: 2, type: "turn_end", stopReason: "end_turn" },
    { sessionId: "a", seq: 3, type: "prompt", text: "two" },
  ]);
  expect(again.read("a", 0, 1).events[0]?.v).toBe(1);
  expect(again.feed(0, 10).events.map((e) => e.pos)).toEqual([1, 2, 3, 4]);
});

test("merges chunks of one message; anything else, or another message, completes it", () => {
  const log = new ActivityLog(dir());
  log.record("s", { type: "chunk", role: "agent", messageId: "m1", text: "Hel" });
  log.record("s", { type: "chunk", role: "agent", messageId: "m1", text: "lo" });
  // Nothing is written until the message is complete.
  expect(log.has("s")).toBe(false);
  log.record("s", { type: "chunk", role: "agent", messageId: "m2", text: "Bye" });
  log.record("s", { type: "chunk", role: "thought", messageId: "m2", text: "hmm" });
  log.record("s", { type: "turn_end", stopReason: "end_turn" });
  log.record("s", { type: "chunk", role: "agent", text: "left open" });
  log.flushAll();
  expect(log.read("s", 0, 10).events.map((e) => (e.type === "message" ? `${e.role}: ${e.text}` : e.type))).toEqual([
    "agent: Hello",
    "agent: Bye",
    "thought: hmm",
    "turn_end",
    "agent: left open",
  ]);
});

test("skips a half-written line and starts the next write on a fresh one", () => {
  const config = dir();
  new ActivityLog(config).record("s", { type: "prompt", text: "one" });
  appendFileSync(join(config, "log", "s.jsonl"), '{"v":1,"sessionId":"s","se');
  const log = new ActivityLog(config);
  log.record("s", { type: "prompt", text: "two" });
  expect(log.read("s", 0, 10).events.map((e) => e.seq)).toEqual([1, 2]);
  expect(readFileSync(join(config, "log", "s.jsonl"), "utf8").split("\n")).toHaveLength(4);
});

test("pages one session by seq", () => {
  const log = new ActivityLog(dir());
  for (const text of ["a", "b", "c"]) log.record("s", { type: "prompt", text });
  const first = log.read("s", 0, 2);
  expect(first.events.map((e) => e.seq)).toEqual([1, 2]);
  const second = log.read("s", Number(first.next), 2);
  expect(second.events.map((e) => e.seq)).toEqual([3]);
  expect(log.read("s", second.next, 2)).toEqual({ events: [], next: 3 });
  // The latest page is the last ones, and pages on from there.
  const latest = log.read("s", 0, 2, true);
  expect(latest.events.map((e) => e.seq)).toEqual([2, 3]);
  expect(latest.next).toBe(3);
});

test("the merged feed pages every session in write order, and picks up new events", () => {
  const log = new ActivityLog(dir());
  log.record("a", { type: "prompt", text: "1" });
  log.record("b", { type: "prompt", text: "2" });
  log.record("a", { type: "prompt", text: "3" });
  const first = log.feed(0, 2);
  const texts = (p: { events: ActivityEvent[] }) => p.events.map((e) => (e.type === "prompt" ? e.text : e.type));
  expect(texts(first)).toEqual(["1", "2"]);
  const second = log.feed(first.next, 2);
  expect(texts(second)).toEqual(["3"]);
  log.record("c", { type: "prompt", text: "4" });
  log.record("b", { type: "prompt", text: "5" });
  expect(texts(log.feed(second.next, 10))).toEqual(["4", "5"]);
  expect(texts(log.feed(0, 2, true))).toEqual(["4", "5"]);
  // Cut to some logs (a space's agents), it pages by the same positions.
  const some = log.feed(0, 10, false, new Set(["a", "c"]));
  expect(texts(some)).toEqual(["1", "3", "4"]);
  expect(texts(log.feed(some.next, 10, false, new Set(["a", "c"])))).toEqual([]);
  // Scrolling back: the page before the oldest one you have.
  expect(texts(log.feed(0, 2, true, undefined, 4))).toEqual(["2", "3"]);
  expect(log.read("a", 0, 1, true, 2).events.map((e) => e.seq)).toEqual([1]);
});

test("the feed follows write order even when the clock goes back across a restart", () => {
  const config = dir();
  const first = new ActivityLog(config);
  first.record("a", { type: "prompt", text: "before" });
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2020-01-01") });
  try {
    const second = new ActivityLog(config);
    second.record("a", { type: "prompt", text: "after" });
    second.record("b", { type: "prompt", text: "other" });
    const page = second.feed(0, 1);
    expect(page.events.map((e) => (e.type === "prompt" ? e.text : ""))).toEqual(["before"]);
    expect(second.feed(page.next, 10).events.map((e) => (e.type === "prompt" ? e.text : ""))).toEqual([
      "after",
      "other",
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("a failed write is reported, not thrown", () => {
  const log = new ActivityLog(dir());
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(() => log.record("../x", { type: "prompt", text: "x" })).not.toThrow();
  expect(error).toHaveBeenCalled();
  error.mockRestore();
  log.record("a", { type: "prompt", text: "fine" });
  expect(log.feed(0, 10).events.map((e) => e.pos)).toEqual([1]);
});

test("refuses session ids that aren't plain, and cuts long summaries", () => {
  const log = new ActivityLog(dir());
  expect(log.has("../x")).toBe(false);
  expect(summarize({ a: 1 })).toBe('{"a":1}');
  expect(summarize("x".repeat(5000))).toHaveLength(2001);
});

const from = (n: number, more?: true) => ({ holder: "h", n, ...(more && { more }) });

test("what one event led to is written at once, with the event on every line", () => {
  const config = dir();
  const log = new ActivityLog(config);
  log.record("s", { type: "prompt", text: "from the server" });
  log.handling("s", { holder: "h", n: 7 }, () => {
    log.record("s", { type: "error", message: "one" });
    log.record("s", { type: "turn_end", stopReason: "end_turn" });
    // Not in the file yet, but known to who asks meanwhile.
    expect(
      readFileSync(join(config, "log", "s.jsonl"), "utf8")
        .trim()
        .split("\n"),
    ).toHaveLength(1);
    expect(log.read("s", 0, 10).events.map((e) => e.type)).toEqual(["prompt", "error", "turn_end"]);
  });
  expect(new ActivityLog(config).read("s", 0, 10).events.map((e) => [e.seq, e.event])).toEqual([
    [1, undefined],
    [2, from(7, true)],
    [3, from(7)],
  ]);
});

test("a message has the event of its last chunk, whichever one completes it", () => {
  const log = new ActivityLog(dir());
  const chunk = (n: number, text: string) =>
    log.handling("s", { holder: "h", n }, () => log.record("s", { type: "chunk", role: "agent", text }));
  chunk(1, "Hel");
  chunk(2, "lo");
  expect(log.messageOpen("s")).toBe(true);
  log.handling("s", { holder: "h", n: 3 }, () => log.record("s", { type: "turn_end", stopReason: "end_turn" }));
  expect(log.messageOpen("s")).toBe(false);
  expect(log.read("s", 0, 10).events.map((e) => [e.type, e.event])).toEqual([
    ["message", from(2)],
    ["turn_end", from(3)],
  ]);
});

test("an event whose write was cut off counts as not logged, and can be logged again", () => {
  const config = dir();
  const file = join(config, "log", "s.jsonl");
  const both = (log: ActivityLog) =>
    log.handling("s", { holder: "h", n: 1 }, () => {
      log.record("s", { type: "error", message: "one" });
      log.record("s", { type: "turn_end", stopReason: "end_turn" });
    });
  const first = new ActivityLog(config);
  first.record("s", { type: "prompt", text: "hi" });
  both(first);
  const lines = readFileSync(file, "utf8").split("\n");
  writeFileSync(file, `${lines.slice(0, 2).join("\n")}\n${lines[2]?.slice(0, 20)}`);

  const again = new ActivityLog(config);
  expect(again.read("s", 0, 10).events.map((e) => e.type)).toEqual(["prompt"]);
  both(again);
  expect(again.read("s", 0, 10).events.map((e) => [e.seq, e.type])).toEqual([
    [1, "prompt"],
    [2, "error"],
    [3, "turn_end"],
  ]);
});
