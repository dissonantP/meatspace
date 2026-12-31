import type { TrackerCard } from "@meatspace/shared";
import { expect, test } from "vitest";
import { clock, day } from "../ui/time";
import { countOf, feedbackOn, lasting, lineOf, subtasksOf } from "./cardText";

const now = Date.parse("2026-03-04T12:00:00Z");
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const card = (over: Partial<TrackerCard>): TrackerCard => ({
  key: "a",
  space: { id: "s", name: "S" },
  status: "queued",
  ...over,
});

test("how long something has run is in whole minutes, hours or days", () => {
  expect(lasting(ago(0.5), now)).toBeUndefined();
  expect(lasting(ago(1), now)).toBe("1 minute");
  expect(lasting(ago(12), now)).toBe("12 minutes");
  expect(lasting(ago(119), now)).toBe("1 hour");
  expect(lasting(ago(3 * 1440), now)).toBe("3 days");
});

test("a card says how it stands: what's needed, what runs, what starts it, or when it finished", () => {
  const at = ago(5);
  const time = clock(new Date(at));
  expect(lineOf(card({ ask: { kind: "asked", text: "Pick a name" } }))).toBe("Pick a name");
  expect(lineOf(card({ ask: { kind: "asked" } }))).toBe("Needs you, but didn't say what for");
  expect(lineOf(card({ ask: { kind: "marked" } }))).toBe("You marked it");
  expect(lineOf(card({ ask: { kind: "lapsed", text: "Not started: lowered" } }))).toBe("Not started: lowered");
  expect(lineOf(card({ ask: { kind: "asked", text: "**Use `a_b`**\n or [this](/x)?" } }))).toBe("Use a_b or this?");
  expect(lineOf(card({ ask: { kind: "permission", text: "Run tests" } }))).toBe("Needs permission: Run tests");
  expect(lineOf(card({ status: "running", since: at }), now)).toBe("Running for 5 minutes");
  expect(lineOf(card({ status: "running" }), now)).toBe("Running");
  expect(lineOf(card({ starts: { on: "agent_free" } }))).toBe("Starts when the agent is free");
  expect(lineOf(card({ starts: { on: "time", at } }), now)).toBe(`Starts at ${time}`);
  expect(lineOf(card({ starts: { on: "limit_reset", at } }), now)).toBe(`Starts when your limit resets, ${time}`);
  expect(lineOf(card({ doneAt: at }), now)).toBe(`Done ${time}`);
  expect(lineOf(card({ doneAt: at, end: "space_deleted" }), now)).toBe(`Space deleted ${time}`);
});

test("a card nobody works on says when it starts, or what its agent left it with", () => {
  const starts = (s: TrackerCard["starts"]) => lineOf(card({ starts: s }), now);
  expect(starts({ on: "task_done", task: "Order **seed**" })).toBe('Starts when "Order seed" is done');
  expect(starts({ on: "task_done" })).toBe("Starts when another task is done");
  expect(starts({ on: "machine_back" })).toBe("Starts when its machine is back");
  expect(starts({ on: "asks_answered" })).toBe("Starts when you've unblocked its agent");
  expect(starts({ on: "in_turn" })).toBe("Starts when its turn comes");
  const waits = (ask: TrackerCard["ask"]) => lineOf(card({ status: "blocked", ask }), now);
  expect(waits({ kind: "left", text: "The beds are dug." })).toBe("Left unfinished: The beds are dug.");
  expect(waits({ kind: "left" })).toBe("Its agent left it unfinished");
  expect(waits({ kind: "stopped" })).toBe("Stopped: tell its agent to go on");
  expect(waits({ kind: "not_started" })).toBe("Not started: tell its agent to begin");
});

test("a time that isn't today says its day", () => {
  const time = clock(new Date(now));
  const [yesterday, tomorrow, later] = [ago(1440), ago(-1440), ago(-3 * 1440)];
  expect(lineOf(card({ doneAt: yesterday }), now)).toBe(`Done yesterday, ${time}`);
  expect(lineOf(card({ doneAt: yesterday, end: "space_deleted" }), now)).toBe(`Space deleted yesterday, ${time}`);
  expect(lineOf(card({ starts: { on: "time", at: tomorrow } }), now)).toBe(`Starts tomorrow, ${time}`);
  expect(lineOf(card({ starts: { on: "time", at: later } }), now)).toBe(`Starts ${day(later)}, ${time}`);
});

test("feedback says which card it's about", () => {
  expect(feedbackOn(card({ id: "r1", title: "Make a page" }), "Bigger text")).toBe(
    'About "Make a page" on the tracker (card r1):\n\nBigger text',
  );
  expect(feedbackOn(card({ ask: { kind: "asked", text: "Which color?" } }), "Blue")).toBe(
    'About "Which color?" on the tracker:\n\nBlue',
  );
});

test("a long ask is cut to its question, or to its end; a permission keeps its start", () => {
  const long = "Some words on it. ".repeat(20);
  const said = (kind: "asked" | "permission", text: string) => lineOf(card({ ask: { kind, text } }));
  expect(said("asked", `${long}Which one, v1.2 or b? I'd take b.`)).toBe("Which one, v1.2 or b?");
  const end = said("asked", `${long}Pick one.`);
  expect(end).toMatch(/^…\S.*Pick one\.$/);
  expect(end.length).toBeLessThanOrEqual(201);
  expect(said("permission", `rm it ${long}`)).toMatch(/^Needs permission: rm it/);
  // An early question isn't what it ended on.
  expect(said("asked", `Why so? ${long}Pick one.`)).toMatch(/Pick one\.$/);
});

test("a permission shows the command as it is", () => {
  const text = "rm -rf /srv/**/cache\n  __pycache__ `x`";
  expect(lineOf(card({ ask: { kind: "permission", text } }))).toBe(
    "Needs permission: rm -rf /srv/**/cache __pycache__ `x`",
  );
});

test("a login is said of the subtask it stops, not of one that waits too", () => {
  const ask = { kind: "login" as const };
  const parts = [card({ title: "A", ask, since: ago(9) }), card({ title: "B", ask, since: ago(5) })];
  expect(lineOf(card({ title: "Shop", ask, since: ago(5), subtasks: parts }))).toBe("B: Needs you to log in");
});

test("what a subtask asks says which one it is", () => {
  const ask = { kind: "asked" as const, text: "Green or yellow?" };
  const banner = card({ key: "c", title: "Banner", status: "blocked", ask });
  const sale = card({ key: "b", title: "Sale", status: "blocked", ask, subtasks: [banner] });
  expect(lineOf(card({ title: "Shop", status: "blocked", ask, subtasks: [card({}), sale] }))).toBe(
    "Banner: Green or yellow?",
  );
  expect(lineOf(banner)).toBe("Green or yellow?");
});

test("it says how many subtasks are done, and that more than one thing waits for the user", () => {
  const done = card({ status: "done" });
  expect(subtasksOf(card({}), [done])).toBe("1 of 1 subtask done");
  expect(subtasksOf(card({ status: "blocked", asks: ["a"] }), [done, card({})])).toBe("1 of 2 subtasks done");
  expect(subtasksOf(card({ status: "blocked", asks: ["a", "b"] }), [done, card({})])).toBe(
    "1 of 2 subtasks done, 2 blocked on you",
  );
  expect(countOf(card({}), [done, card({})])).toBe("1/2");
  expect(countOf(card({ status: "blocked", asks: ["a", "b"] }), [done])).toBe("1/1, 2 blocked");
  expect(subtasksOf(card({ status: "sleeping", asks: ["a", "b"] }), [done])).toBe("1 of 1 subtask done");
});

test("what's asked loses its marks, and whole it keeps its lines", () => {
  const asked = card({ ask: { kind: "asked", text: "> Which one?\n>\n- **this**\n- that" } });
  expect(lineOf(asked)).toBe("Which one? this that");
  expect(lineOf(asked, now, true)).toBe("Which one?\n\nthis\nthat");
});

test("a card with no start or question isn't called running unless it is", () => {
  expect(lineOf(card({ status: "queued" }))).toBe("Waiting to start");
  expect(lineOf(card({ status: "sleeping" }))).toBe("Sleeping");
  expect(lineOf(card({ status: "blocked" }))).toBe("Waiting for you");
  expect(lineOf(card({ status: "running" }))).toBe("Running");
});
