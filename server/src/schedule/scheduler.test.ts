import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { Scheduler } from "./scheduler";

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});
const file = () => join(mkdtempSync(join(tmpdir(), "meatspace-schedule-")), "schedule.json");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a job runs every interval once started, and not after it's removed", async () => {
  const s = new Scheduler(file());
  let runs = 0;
  s.set("a", 50, () => runs++);
  await wait(120);
  expect(runs).toBe(0);
  stops.push(s.start());
  await wait(180);
  expect(runs).toBeGreaterThanOrEqual(2);
  s.remove("a");
  const was = runs;
  await wait(120);
  expect(runs).toBe(was);
});

test("a restart keeps a job's clock: one that came due meanwhile runs at once", async () => {
  const f = file();
  let now = 1_000_000;
  const first = new Scheduler(f, { now: () => now, after: (ms, fn) => setTimeout(fn, ms) });
  first.set("a", 60_000, () => undefined);
  now += 120_000;
  let runs = 0;
  const second = new Scheduler(f, { now: () => now, after: (ms, fn) => setTimeout(fn, ms) });
  second.set("a", 60_000, () => runs++);
  stops.push(second.start());
  await wait(30);
  expect(runs).toBe(1);
});

test("a run still going makes the next one wait", async () => {
  const s = new Scheduler(file());
  let running = 0;
  let most = 0;
  s.set("a", 20, async () => {
    running++;
    most = Math.max(most, running);
    await wait(100);
    running--;
  });
  stops.push(s.start());
  await wait(250);
  expect(most).toBe(1);
});

test("a job can say when it's next due, and is never run when that isn't a time", async () => {
  const s = new Scheduler(file());
  let runs = 0;
  // Due on the next multiple of 40ms after its last run, like a cron schedule.
  s.set(
    "a",
    (last) => (Math.floor(last / 40) + 1) * 40,
    () => runs++,
  );
  s.set(
    "never",
    () => Number.POSITIVE_INFINITY,
    () => runs++,
  );
  expect(s.due("never")).toBeUndefined();
  expect((s.due("a") ?? 0) % 40).toBe(0);
  stops.push(s.start());
  await wait(150);
  expect(runs).toBeGreaterThanOrEqual(2);
  expect(runs).toBeLessThanOrEqual(4);
});
