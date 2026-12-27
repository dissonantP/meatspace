import { cpus, totalmem } from "node:os";
import type { Program, SystemLoad } from "@meatspace/shared";
import { type Proc, readProcs, usedMemory } from "./procs";

/** Clock ticks per second, as Linux reports CPU time in /proc (USER_HZ, 100 on every common build). */
const TICKS = 100;

/** Who a process tree belongs to: a space's agent or terminal, or the server. */
export type Owner = Pick<Program, "kind" | "name" | "spaceId">;

/** Finds the owner of a process that starts a tree of its own (by its pid or command line). */
export type Owners = (proc: Proc) => Owner | undefined;

type Sample<T> = { at: number; value: T };

/** A read this old isn't compared with: CPU use since then says little about now. */
const STALE_MS = 15_000;

/**
 * The machine's CPU and memory, with its programs when asked. CPU use is measured between one
 * read and the one before, so a first read waits a moment to have something to compare with.
 */
export class LoadMonitor {
  private lastCpu?: Sample<{ idle: number; total: number }>;
  private lastProcs?: Sample<Map<string, number>>;

  constructor(
    private readonly read = readProcs,
    private readonly firstWaitMs = 500,
  ) {}

  /** The machine's load; with `owners`, its programs too (each by its share of the whole machine). */
  async load(owners?: Owners): Promise<SystemLoad> {
    const procs = owners && (await this.procsSince());
    const cpu = await this.cpuSince();
    return {
      cpu,
      cores: cpus().length,
      memory: { used: await usedMemory(), total: totalmem() },
      ...(owners && procs ? { programs: group(procs.procs, owners, procs.cpuOf) } : {}),
    };
  }

  /** The share of all cores busy since the last read. */
  private async cpuSince(): Promise<number> {
    const read = () => {
      const times = cpus().map((c) => c.times);
      const idle = times.reduce((n, t) => n + t.idle, 0);
      return { idle, total: times.reduce((n, t) => n + t.idle + t.user + t.nice + t.sys + t.irq, 0) };
    };
    const prev = await this.since(this.lastCpu, read);
    const now = read();
    this.lastCpu = { at: Date.now(), value: now };
    const total = now.total - prev.value.total;
    return total > 0 ? (1 - (now.idle - prev.value.idle) / total) * 100 : 0;
  }

  /** The processes now, and each one's share of all cores since the last read. */
  private async procsSince() {
    const ticksOf = (procs: Proc[]) => new Map(procs.map((p) => [key(p), p.ticks]));
    const prev = await this.since(this.lastProcs, async () => ticksOf(await this.read()));
    const procs = await this.read();
    this.lastProcs = { at: Date.now(), value: ticksOf(procs) };
    const seconds = (this.lastProcs.at - prev.at) / 1000 || 1;
    const cores = cpus().length;
    const cpuOf = (p: Proc) => {
      const before = prev.value.get(key(p));
      return before === undefined ? 0 : ((p.ticks - before) / TICKS / seconds / cores) * 100;
    };
    return { procs, cpuOf };
  }

  /** What to compare a read with: the one before, or if that's none or old, one taken a moment before. */
  private async since<T>(last: Sample<T> | undefined, read: () => T | Promise<T>): Promise<Sample<T>> {
    if (last && Date.now() - last.at < STALE_MS) return last;
    const sample = { at: Date.now(), value: await read() };
    await new Promise((r) => setTimeout(r, this.firstWaitMs));
    return sample;
  }
}

/** A process by its pid and start time, so a reused pid isn't taken for the one before it. */
const key = (p: Proc) => `${p.pid}:${p.start}`;

/** A process no owner has, grouped by its name; kernel threads (no command line) as one. */
const other = (p: Proc) => {
  const name = p.args.length ? p.name : "Linux kernel";
  return { id: `other:${name}`, owner: { kind: "other" as const, name } };
};

/**
 * Each owned process tree as one program (a tree inside another owner's counts for the inner one),
 * and every other process grouped by its name.
 */
function group(procs: Proc[], owners: Owners, cpuOf: (p: Proc) => number): Program[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const ownerOf = new Map<number, { id: string; owner: Owner } | undefined>();
  const resolve = (p: Proc): { id: string; owner: Owner } | undefined => {
    if (ownerOf.has(p.pid)) return ownerOf.get(p.pid);
    const own = owners(p);
    // macOS may list its first process as its own parent.
    const parent = p.ppid === p.pid ? undefined : byPid.get(p.ppid);
    const found = own ? { id: `${own.kind}:${p.pid}`, owner: own } : parent && resolve(parent);
    ownerOf.set(p.pid, found);
    return found;
  };
  const programs = new Map<string, Program>();
  for (const p of procs) {
    const { id, owner } = resolve(p) ?? other(p);
    const program = programs.get(id) ?? { id, ...owner, processes: 0, cpu: 0, memory: 0 };
    program.processes++;
    program.cpu += cpuOf(p);
    program.memory += p.rss;
    programs.set(id, program);
  }
  return [...programs.values()];
}
