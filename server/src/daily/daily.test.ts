import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActivityEvent, ActivityPayload } from "@meatspace/shared";
import { expect, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import type { Briefings } from "../chain/briefings";
import { chatOnly } from "../machines/levels";
import type { Every, Scheduler } from "../schedule/scheduler";
import { DailyGoals, type DailyGoalsOptions } from "./daily";

const local = (day: number, hour: number) => new Date(2026, 11, day, hour);

/** Daily goals over a log whose events are written at the times given, with a clock and a day's end to set. */
function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "meatspace-daily-"));
  const clock = { now: local(24, 9).getTime(), endsAt: 0 };
  let next: Every | undefined;
  const asked: string[] = [];
  const agentsAsked: ActivityEvent[][] = [];
  const summarize = vi.fn(async (prompt: string) => {
    asked.push(prompt);
    return "You planned the garden.";
  });
  const briefings = {
    originOf: () => undefined,
    // Moved during the day, so found under both places.
    changes: () => ({
      changes: ["Shed", "Garden"].map((space) => ({ session: { id: "s1" }, place: ["Home", space], news: [] })),
      closed: [{ at: "", text: "closed by the user" }],
    }),
    summarizeLog: async (
      _: string,
      { changes, closed }: { changes: { news: ActivityEvent[] }[]; closed: unknown[] },
    ) => {
      expect(closed).toEqual([]);
      agentsAsked.push(changes.flatMap((c) => c.news));
      return "Built the beds.";
    },
  } as unknown as Briefings;
  // Read again each time, as what a day covers is found in the files.
  const activity = () => new ActivityLog(dataDir);
  const log = (at: Date, ...payloads: ActivityPayload[]) => {
    vi.useFakeTimers({ now: at, toFake: ["Date"] });
    const writer = activity();
    for (const p of payloads) writer.record("s1", p);
    vi.useRealTimers();
  };
  const open = (more: Partial<DailyGoalsOptions> = {}) =>
    new DailyGoals({
      activity: activity(),
      briefings,
      scheduler: { set: (_: string, every: Every) => (next = every) } as unknown as Scheduler,
      summarize,
      inputChars: 200_000,
      levels: chatOnly(),
      dataDir,
      dayEnd: { get: () => clock.endsAt, set: (h) => (clock.endsAt = h) },
      now: () => clock.now,
      ...more,
    });
  return {
    clock,
    asked,
    agentsAsked,
    summarize,
    log,
    open,
    due: (last: Date) => new Date((next as (last: number) => number)(last.getTime())),
    file: () => readFileSync(join(dataDir, "daily.json"), "utf8"),
  };
}
const wrote = (text: string) => ({ type: "prompt", text, wrote: text, answersUser: true }) as ActivityPayload;
const said = (text: string): ActivityPayload => ({ type: "message", role: "agent", text });
const end = { type: "turn_end", stopReason: "end_turn" } as ActivityPayload;

test("a todo keeps the day it's from until it's checked off, and stays on that day", () => {
  const s = setup();
  const daily = s.open();
  const todo = daily.addTodo("Water the plants", "2026-12-24");
  s.clock.now = local(26, 9).getTime();
  expect(daily.page()).toMatchObject({ today: "2026-12-26", todos: [{ day: "2026-12-24" }] });
  daily.changeTodo(todo.id, { done: true });
  s.clock.now = local(27, 9).getTime();
  daily.changeTodo(todo.id, { text: "Water all the plants", done: true });
  expect(s.open().page().todos).toEqual([{ ...todo, text: "Water all the plants", done: "2026-12-26" }]);
  daily.changeTodo(todo.id, { done: false });
  expect(s.open().page().todos).toEqual([{ ...todo, text: "Water all the plants" }]);
  daily.removeTodo(todo.id);
  expect(daily.page().todos).toEqual([]);
  expect(() => daily.removeTodo(todo.id)).toThrow("no todo");
});

test("a todo can be planned for a later day, not for one that's over", () => {
  const daily = setup().open();
  expect(daily.addTodo("Book a hotel", "2026-12-30").day).toBe("2026-12-30");
  expect(() => daily.addTodo("Too late", "2026-12-23")).toThrow("that day is over");
});

test("each day that's over gets what the user did and, apart from it, what agents did", async () => {
  const s = setup();
  s.log(local(23, 10), wrote("plan the garden"), said("Beds are built."), end);
  s.log(local(24, 10), wrote("today's own"));
  const daily = s.open();
  await daily.writeDays();
  expect(daily.page().days).toEqual(["2026-12-23"]);
  expect(daily.entry("2026-12-23")).toEqual({ you: "You planned the garden.", agents: "Built the beds." });
  expect(s.asked).toHaveLength(1);
  expect(s.asked[0]).toContain('"wrote":"plan the garden"');
  expect(s.asked[0]).not.toContain("today's own");
  expect(s.agentsAsked).toEqual([[expect.objectContaining({ text: "Beds are built." })]]);
  expect(await daily.messages("2026-12-23")).toEqual([
    { at: local(23, 10).toISOString(), space: "Home / Garden", text: "plan the garden" },
  ]);
  // Written once.
  await s.open().writeDays();
  expect(s.asked).toHaveLength(1);
});

test("a part that couldn't be written is tried again, and nothing the user wrote is written over", async () => {
  const s = setup();
  s.log(local(23, 10), wrote("plan the garden"));
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  s.summarize.mockRejectedValueOnce(new Error("no usage left"));
  const daily = s.open();
  await daily.writeDays();
  expect(errors).toHaveBeenCalledOnce();
  errors.mockRestore();
  expect(daily.entry("2026-12-23")).toEqual({ agents: "Built the beds." });
  daily.correct("2026-12-23", { agents: "Built two beds." });
  // An hour later, not the next night.
  expect(s.due(local(24, 9))).toEqual(local(24, 10));
  await daily.writeDays();
  expect(daily.entry("2026-12-23")).toEqual({ you: "You planned the garden.", agents: "Built two beds." });
  expect(s.due(local(24, 9))).toEqual(local(25, 0));
});

test("a day the user corrects while it's being written keeps their text", async () => {
  const s = setup();
  s.log(local(23, 10), wrote("plan the garden"));
  const daily = s.open();
  s.summarize.mockImplementationOnce(async () => {
    daily.correct("2026-12-23", { you: "Mine." });
    return "Claude's.";
  });
  await daily.writeDays();
  expect(daily.entry("2026-12-23").you).toBe("Mine.");
});

test("a day without a message of the user's asks Claude nothing", async () => {
  const s = setup();
  s.log(local(23, 10), said("Beds are built."), end);
  const daily = s.open();
  await daily.writeDays();
  expect(s.asked).toEqual([]);
  expect(daily.entry("2026-12-23")).toEqual({ you: "", agents: "Built the beds." });
});

test("the day ends when the user says, and moving it leaves no message out or in twice", async () => {
  const s = setup();
  s.log(local(23, 10), wrote("first"));
  s.log(local(24, 2), wrote("late at night"));
  s.log(local(24, 12), wrote("noon"));
  s.log(local(25, 2), wrote("later at night"));
  s.clock.endsAt = 4;
  s.clock.now = local(24, 3).getTime();
  const daily = s.open();
  expect(daily.today()).toBe("2026-12-23");
  expect(s.due(local(24, 3))).toEqual(local(24, 4));
  s.clock.now = local(24, 9).getTime();
  await daily.writeDays();
  daily.setDayEnd(0);
  s.clock.now = local(25, 9).getTime();
  await daily.writeDays();
  const texts = async (day: string) => (await daily.messages(day)).map((m) => m.text);
  expect(await texts("2026-12-23")).toEqual(["first", "late at night"]);
  expect(await texts("2026-12-24")).toEqual(["noon"]);
  // From noon on, it's the evening before.
  daily.setDayEnd(22);
  s.clock.now = local(26, 23).getTime();
  expect(daily.today()).toBe("2026-12-27");
});

test("search finds every word in records, messages, what they answered, and todos, newest first", async () => {
  const s = setup();
  s.log(local(23, 10), said("Tulips or roses?"), wrote("roses please"));
  const daily = s.open();
  await daily.writeDays();
  daily.addTodo("Buy roses", "2026-12-24");
  expect((await daily.search("ROSES")).map((h) => [h.day, h.from, h.text])).toEqual([
    ["2026-12-24", "todo", "Buy roses"],
    ["2026-12-23", "message", "roses please"],
  ]);
  expect(await daily.search("tulips please")).toHaveLength(1);
  expect(await daily.search("garden planned")).toMatchObject([{ from: "what you did" }]);
  expect(await daily.search("tulips garden")).toEqual([]);
});

test("the log is needed from the first day that isn't written", async () => {
  const s = setup();
  s.log(local(23, 10), wrote("plan the garden"));
  const daily = s.open();
  expect(daily.readTo()).toBe(local(23, 0).toISOString());
  await daily.writeDays();
  expect(daily.readTo()).toBe(local(24, 0).toISOString());
});
