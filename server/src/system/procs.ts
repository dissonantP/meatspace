import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { freemem, platform, totalmem } from "node:os";
import { basename } from "node:path";
import { readMacProcs, readMacUsedMemory } from "./mac";

/** One process as /proc has it: its program's name, CPU time so far (clock ticks) and resident memory (bytes). */
export type Proc = {
  pid: number;
  ppid: number;
  name: string;
  args: string[];
  ticks: number;
  start: number;
  rss: number;
};

/** The memory page size, which /proc counts resident memory in (16 KB on a Pi 5, 4 KB on most). */
let page: number | undefined;
const pageSize = () => (page ??= Number(execFileSync("getconf", ["PAGESIZE"], { encoding: "utf8" })));

const onMac = platform() === "darwin";

/** The memory in use, in bytes. */
export const usedMemory = (): number | Promise<number> => (onMac ? readMacUsedMemory() : totalmem() - freemem());

/** Every process on this machine (Linux /proc, or `ps` on macOS); those that exit while being read are left out. */
export const readProcs = (): Proc[] | Promise<Proc[]> => (onMac ? readMacProcs() : readLinuxProcs());

export function readLinuxProcs(): Proc[] {
  return readdirSync("/proc").flatMap((entry) => {
    if (!/^\d+$/.test(entry)) return [];
    try {
      return [readProc(Number(entry))];
    } catch {
      return [];
    }
  });
}

function readProc(pid: number): Proc {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  // The name is in parentheses and may hold spaces or parentheses itself.
  const close = stat.lastIndexOf(")");
  const comm = stat.slice(stat.indexOf("(") + 1, close);
  // Fields from the state on: state(3) ppid(4) … utime(14) stime(15) … starttime(22) vsize(23) rss(24).
  const f = stat.slice(close + 2).split(" ");
  const field = (n: number) => Number(f[n - 3]);
  const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
  return {
    pid,
    ppid: field(4),
    // The kernel's name is cut at 15 characters; the program's own path isn't.
    name: args[0] ? basename(args[0].split(" ")[0] as string) : comm,
    args,
    ticks: field(14) + field(15),
    start: field(22),
    rss: field(24) * pageSize(),
  };
}
