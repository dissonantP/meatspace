import { existsSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { SOCKET, UPDATE_WAITS } from "./holder/places";
import type { LostWakeup } from "./manager";

/** How long what runs the agents may take to end before it's killed. */
const END_MS = 15_000;
/** How long the new version may take to come up before trying to reach it. */
const START_MS = 60_000;

/**
 * Has a new version of what runs this machine's agents take over at a quiet moment. install.sh put it beside the one
 * that runs and left a mark in that one's folder, which goes with it; this looks for the mark, and once no agent is at
 * anything ends the old one, whose unit then starts the new. Nothing is held back for it, so on a busy machine it may
 * wait long: `deploy.sh --now` doesn't.
 */
export class HolderUpdate {
  private readonly mark: string;
  private switching = false;

  constructor(
    private readonly folder: string,
    private readonly opts: {
      /** The manager's `renewHolder`. */
      renew: (
        since: number,
        end: (pid: number) => Promise<void>,
      ) => { lost: LostWakeup[]; renewed: Promise<void> } | undefined;
      /** Whether something else is under way that the agents are needed for. */
      busy: () => boolean;
      /** Tells an agent that its wakeup is lost. */
      lost: (wakeup: LostWakeup) => void;
      end?: (pid: number) => Promise<void>;
      startMs?: number;
    },
  ) {
    this.mark = join(folder, UPDATE_WAITS);
  }

  /** Whether the new version takes over just now. */
  get isSwitching() {
    return this.switching;
  }

  /** To be called again and again. */
  async look(): Promise<void> {
    if (this.switching || this.opts.busy()) return;
    const since = statSync(this.mark, { throwIfNoEntry: false })?.mtimeMs;
    if (since === undefined) return;
    const { end = endProcess } = this.opts;
    const update = this.opts.renew(since, async (pid) => {
      await end(pid);
      // The old one leaves its socket behind, which would pass for the new one's.
      rmSync(join(this.folder, SOCKET), { force: true });
      await this.isUp();
    });
    if (!update) return;
    this.switching = true;
    console.log("agents: all are quiet, so the new version of what runs them takes over");
    try {
      await update.renewed;
      console.log("agents: the new version runs");
    } finally {
      // Lost either way. Should this server end before it gets here, the next one finds them in the log.
      for (const wakeup of update.lost) this.opts.lost(wakeup);
      // It's gone with the old one's folder already, unless that was kept; left there, this would never end.
      rmSync(this.mark, { force: true });
      this.switching = false;
    }
  }

  /** Resolves once something listens where the old one did, or after a while: whoever attaches says what's wrong then. */
  private async isUp() {
    const until = Date.now() + (this.opts.startMs ?? START_MS);
    while (!existsSync(join(this.folder, SOCKET)) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  }
}

/** Ends a process that isn't a child of this one, and waits until it's gone. */
export async function endProcess(pid: number, patience = END_MS): Promise<void> {
  // Others mean a group of processes, this one's own among them.
  if (!Number.isInteger(pid) || pid <= 1) throw new Error(`${pid} is no process to end`);
  const signal = (name: NodeJS.Signals | 0) => {
    try {
      return process.kill(pid, name);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ESRCH") return false;
      throw e;
    }
  };
  const killAt = Date.now() + patience;
  let killed = false;
  for (let there = signal("SIGTERM"); there; there = signal(0)) {
    if (!killed && Date.now() >= killAt) killed = signal("SIGKILL");
    await new Promise((r) => setTimeout(r, 50));
  }
}
