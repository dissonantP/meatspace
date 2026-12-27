import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import type { Proc } from "./procs";

// macOS has no /proc: its own `ps` and `vm_stat` are asked instead, without holding up the process that asks.

const run = async (program: string, args: string[]) =>
  (
    await promisify(execFile)(program, args, {
      env: { LC_ALL: "C" },
      maxBuffer: 8 * 1024 * 1024,
      timeout: 3000,
    })
  ).stdout;

export async function readMacProcs(): Promise<Proc[]> {
  // Two lists, as a program's path and its arguments may both hold spaces: each must come last in its own.
  const [programs, commands] = await Promise.all([
    run("/bin/ps", ["-axwwo", "pid=,comm="]),
    run("/bin/ps", ["-axwwo", "pid=,ppid=,rss=,time=,command="]),
  ]);
  return parsePs(programs, commands);
}

/** The processes in `ps`'s two lists (see readMacProcs). */
export function parsePs(programs: string, commands: string): Proc[] {
  const names = new Map(
    programs.split("\n").flatMap((line) => {
      const [, pid, path] = /^\s*(\d+)\s+(.+)$/.exec(line) ?? [];
      return path ? [[Number(pid), basename(path.trim())] as const] : [];
    }),
  );
  return commands.split("\n").flatMap((line) => {
    const [, pid, ppid, rss, time, command] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d:.-]+)\s+(.+)$/.exec(line) ?? [];
    if (!command) return [];
    const args = command.split(" ").filter(Boolean);
    return [
      {
        pid: Number(pid),
        ppid: Number(ppid),
        name: names.get(Number(pid)) ?? basename(args[0] ?? ""),
        args,
        // As Linux counts it, in hundredths of a second.
        ticks: Math.round(seconds(time as string) * 100),
        start: 0,
        rss: Number(rss) * 1024,
      },
    ];
  });
}

/** `ps`'s CPU time, [[days-]hours:]minutes:seconds, in seconds. */
function seconds(time: string): number {
  const [clock = "", days] = time.split("-").reverse();
  return Number(days ?? 0) * 86_400 + clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}

export const readMacUsedMemory = async () => parseVmStat(await run("/usr/bin/vm_stat", []));

/** What Activity Monitor calls used: apps' memory, the wired and the compressed, from `vm_stat`'s page counts. */
export function parseVmStat(text: string): number {
  const size = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const pages = (name: string) => {
    const found = new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1];
    if (!found || !size) throw new Error("vm_stat said something unexpected");
    return Number(found);
  };
  const apps = pages("Anonymous pages") - pages("Pages purgeable");
  return (apps + pages("Pages wired down") + pages("Pages occupied by compressor")) * size;
}
