import type { TrackerCard } from "@meatspace/shared";
import { expect, test } from "vitest";
import { clock, day } from "../ui/time";
import { feedbackOn, lasting, lineOf } from "./cardText";

const now = Date.parse("2026-03-04T12:00:00Z");
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const card = (over: Partial<TrackerCard>): TrackerCard => ({ key: "a", space: { id: "s", name: "S" }, ...over });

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
  expect(lineOf(card({ ask: { kind: "asked" } }))).toBe("Waiting for your answer");
  expect(lineOf(card({ ask: { kind: "permission", text: "Run tests" } }))).toBe("Needs permission: Run tests");
  expect(lineOf(card({ running: true, since: at }), now)).toBe("Running for 5 minutes");
  expect(lineOf(card({ running: true }), now)).toBe("Running");
  expect(lineOf(card({ since: at }), now)).toBe("Nothing running for 5 minutes");
  expect(lineOf(card({ starts: { on: "agent_free" } }))).toBe("Starts when the agent is free");
  expect(lineOf(card({ starts: { on: "time", at } }), now)).toBe(`Starts at ${time}`);
  expect(lineOf(card({ starts: { on: "limit_reset", at } }), now)).toBe(`Starts when your limit resets, ${time}`);
  expect(lineOf(card({ doneAt: at }), now)).toBe(time);
  expect(lineOf(card({ doneAt: at, end: "space_deleted" }), now)).toBe(`Space deleted, ${time}`);
});

test("a time that isn't today says its day", () => {
  const time = clock(new Date(now));
  const [yesterday, tomorrow, later] = [ago(1440), ago(-1440), ago(-3 * 1440)];
  expect(lineOf(card({ doneAt: yesterday }), now)).toBe(`Yesterday, ${time}`);
  expect(lineOf(card({ doneAt: yesterday, end: "space_deleted" }), now)).toBe(`Space deleted, yesterday, ${time}`);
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
