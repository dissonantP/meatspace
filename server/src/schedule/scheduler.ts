import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { writeJsonFile } from "../json-file";

/** The longest delay setTimeout takes (about 24.8 days); a job due later waits in steps. */
const MAX_DELAY = 2 ** 31 - 1;

const LastRuns = z.record(z.string(), z.number());

/** What a scheduler tells time by: the time in ms, and a timer that fires after that many of its ms. */
export type Clock = { now: () => number; after: (ms: number, fn: () => void) => NodeJS.Timeout };
const realClock: Clock = { now: Date.now, after: (ms, fn) => setTimeout(fn, ms) };

/**
 * When a job is next due after it last ran at `last` (ms): every this many ms, or a function. A
 * time that isn't finite means never again.
 */
export type Every = number | ((last: number) => number);

type Job = { next: (last: number) => number; run: () => unknown; timer?: NodeJS.Timeout; running?: boolean };

/**
 * Runs jobs every so often. Each job's last run is kept in `file`, so a restart doesn't reset its
 * clock: a job that came due while the server was down runs as soon as it's set again. A new job
 * first runs one interval after it's set. A run still going when the next is due makes that one
 * wait for the following interval. Nothing runs until `start()`.
 *
 * Kept small and general: subscriptions deliver with it, and scheduled tasks run on it.
 */
export class Scheduler {
  private readonly jobs = new Map<string, Job>();
  private lastRuns: Record<string, number>;
  private started = false;

  constructor(
    private readonly file: string,
    private readonly clock: Clock = realClock,
  ) {
    this.lastRuns = existsSync(file) ? LastRuns.parse(JSON.parse(readFileSync(file, "utf8"))) : {};
  }

  /** Runs `run` every `every`, replacing any job with this id. */
  set(id: string, every: Every, run: () => unknown) {
    this.clear(id);
    if (this.lastRuns[id] === undefined) this.mark(id);
    this.jobs.set(id, { next: typeof every === "number" ? (last) => last + every : every, run });
    if (this.started) this.arm(id);
  }

  /** When the job last ran, or was first set (ms). */
  lastRun(id: string): number | undefined {
    return this.lastRuns[id];
  }

  /** Carries a job's clock from where it ran before: set after it, what came due since then runs. */
  since(id: string, at: number) {
    this.lastRuns[id] = Math.min(at, this.clock.now());
    this.save();
  }

  /** Stops the job and forgets its last run. */
  remove(id: string) {
    this.clear(id);
    this.jobs.delete(id);
    if (this.lastRuns[id] === undefined) return;
    const { [id]: _, ...rest } = this.lastRuns;
    this.lastRuns = rest;
    this.save();
  }

  /** When the job is next due (ms), if it's set and ever will be. */
  due(id: string): number | undefined {
    const job = this.jobs.get(id);
    const due = job?.next(this.lastRuns[id] ?? this.clock.now());
    return due !== undefined && Number.isFinite(due) ? due : undefined;
  }

  /** If the job came due and didn't run, it doesn't run for that any more, only when it's next due. */
  skipMissed(id: string) {
    const due = this.due(id);
    if (due !== undefined && due <= this.clock.now()) this.mark(id);
  }

  /** Starts running the jobs; the returned function stops them. */
  start(): () => void {
    this.started = true;
    for (const id of this.jobs.keys()) this.arm(id);
    return () => {
      this.started = false;
      for (const id of this.jobs.keys()) this.clear(id);
    };
  }

  private arm(id: string) {
    const job = this.jobs.get(id);
    const due = this.due(id);
    if (!job || due === undefined) return;
    const delay = Math.min(Math.max(0, due - this.clock.now()), MAX_DELAY);
    job.timer = this.clock.after(delay, () => {
      job.timer = undefined;
      if (this.clock.now() < due) return this.arm(id);
      const before = this.lastRuns[id];
      this.mark(id);
      this.arm(id);
      if (job.running) return;
      job.running = true;
      void Promise.resolve()
        .then(job.run)
        .then((ran) => {
          // It couldn't run just now: still due, as at a start, and at its next time.
          if (ran === false && before !== undefined && this.jobs.get(id) === job) this.since(id, before);
        })
        .catch((e: Error) => console.error(`scheduled job ${id}:`, e))
        .finally(() => {
          job.running = false;
        });
    });
    job.timer.unref();
  }

  private clear(id: string) {
    const job = this.jobs.get(id);
    if (job?.timer) clearTimeout(job.timer);
    if (job) job.timer = undefined;
  }

  private mark(id: string) {
    this.lastRuns = { ...this.lastRuns, [id]: this.clock.now() };
    this.save();
  }

  private save() {
    writeJsonFile(this.file, this.lastRuns);
  }
}
