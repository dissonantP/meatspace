import { cpus } from "node:os";
import type { AgentSession } from "@meatspace/shared";
import { expect, test } from "vitest";
import { LoadMonitor } from "./load";
import { claudeSessionOf, meatspaceOwners } from "./owners";
import { type Proc, readProcs } from "./procs";

const proc = (pid: number, ppid: number, name: string, ticks: number, rss = 1000, args: string[] = [name]): Proc => ({
  pid,
  ppid,
  name,
  args,
  ticks,
  start: pid,
  rss,
});

test("finds the session a Claude process runs", () => {
  expect(claudeSessionOf(["claude", "--verbose", "--session-id=abc"])).toBe("abc");
  expect(claudeSessionOf(["claude", "--resume", "def"])).toBe("def");
  expect(claudeSessionOf(["bash"])).toBeUndefined();
});

test("each agent, terminal and the server is one program with all it started; the rest are grouped by name", async () => {
  // A second read later: each process's CPU is what it used in between.
  let ticks = 0;
  const read = () => [
    proc(1, 0, "init", ticks),
    proc(10, 1, "node", 0, 5000),
    proc(11, 10, "node", ticks * 2, 2000, ["node", "acp"]),
    proc(12, 11, "claude", ticks * 3, 3000, ["claude", "--session-id=s1"]),
    proc(13, 12, "bash", ticks, 500),
    proc(20, 1, "bash", ticks, 700),
    proc(21, 20, "vim", 0, 300),
    proc(30, 1, "chrome", ticks, 100),
    proc(31, 1, "chrome", ticks, 100),
    proc(40, 2, "kworker/0:1", ticks, 0, []),
    proc(41, 2, "ksoftirqd/0", ticks, 0, []),
  ];
  const monitor = new LoadMonitor(() => {
    const procs = read();
    ticks += 100;
    return procs;
  }, 1000);
  const owners = meatspaceOwners({
    serverPids: [10],
    terminals: [{ id: "t1", name: "", cwd: "/", foreground: "vim", cols: 80, rows: 24, spaceId: "sp", pid: 20 }],
    sessions: [{ id: "s1", spaceId: "sp", title: "x" } as AgentSession],
    spaceName: (id) => (id === "sp" ? "Builder" : undefined),
  });
  const load = await monitor.load(owners);
  const byName = (kind: string, name: string) => load.programs?.find((p) => p.kind === kind && p.name === name);
  // Shares of the whole machine: 100 ticks a second is one core.
  const core = 100 / cpus().length;
  expect(byName("agent", "Builder")).toEqual({
    id: "agent:12",
    kind: "agent",
    name: "Builder",
    spaceId: "sp",
    processes: 2,
    cpu: expect.any(Number),
    memory: 3500,
  });
  expect(byName("terminal", "Builder · vim")).toMatchObject({ spaceId: "sp", processes: 2, memory: 1000 });
  expect(byName("server", "Meatspace")).toMatchObject({ processes: 2, memory: 7000 });
  // The reads are about a second apart, however long the machine took to get to the second one.
  const near = (cpu: number | undefined, cores: number) => {
    expect(cpu).toBeGreaterThan(cores * core * 0.5);
    expect(cpu).toBeLessThan(cores * core * 1.1);
  };
  near(byName("agent", "Builder")?.cpu, 4);
  near(byName("server", "Meatspace")?.cpu, 2);
  expect(byName("other", "chrome")).toMatchObject({ processes: 2, memory: 200 });
  expect(byName("other", "Linux kernel")).toMatchObject({ processes: 2, memory: 0 });
  expect(load.memory.total).toBeGreaterThan(0);
  // Without owners, only the machine's totals.
  expect((await monitor.load()).programs).toBeUndefined();
  expect(load.cores).toBeGreaterThan(0);
});

test("reads this machine's processes, this one among them", () => {
  const me = readProcs().find((p) => p.pid === process.pid);
  expect(me).toMatchObject({ ppid: process.ppid });
  expect(me?.args[0]).toBe(process.execPath);
  expect(me?.name).toBe("node");
  // In bytes, whatever the machine's page size.
  const rss = process.memoryUsage().rss;
  expect(me?.rss).toBeGreaterThan(rss / 2);
  expect(me?.rss).toBeLessThan(rss * 2);
});
