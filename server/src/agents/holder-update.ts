import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { SOCKET, UPDATE_WAITS } from "./holder/places";
import type { LostWakeup } from "./manager";
import { isMeatspaceHost } from "./off-machine";

/** How long what runs the agents may take to end before it's killed. */
const END_MS = 15_000;
/** How long the new version may take to come up before trying to reach it. */
const START_MS = 60_000;

/** Where a newer version of what runs a host's agents may wait. */
export type Waiting = {
  /** Since when one does (ms), if one does. */
  since(): number | undefined;
  /** Ends the one that runs, for the new one to start. */
  end(pid: number): Promise<void>;
  /** It was tried, whatever came of it. */
  done(): void;
};

/**
 * On this machine: install.sh put it beside the one that runs and left a mark in that one's folder, which goes with it;
 * the unit starts it once the old one has ended.
 */
export function waitingHere(folder: string, { end = endProcess, startMs = START_MS } = {}): Waiting {
  const [mark, socket] = [join(folder, UPDATE_WAITS), join(folder, SOCKET)];
  return {
    since: () => statSync(mark, { throwIfNoEntry: false })?.mtimeMs,
    async end(pid) {
      await end(pid);
      // The old one leaves its socket behind, which would pass for the new one's.
      rmSync(socket, { force: true });
      // Until something listens there, or for a while: whoever attaches says what's wrong then.
      const until = Date.now() + startMs;
      while (!existsSync(socket) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    },
    // It's gone with the old one's folder already, unless that was kept; left there, this would never end.
    done: () => rmSync(mark, { force: true }),
  };
}

/**
 * Has a new version of what runs a host's agents take over at a quiet moment: this looks whether one waits, and once no
 * agent there is at anything ends the old one. Nothing is held back for it, so on a busy machine it may wait long:
 * `deploy.sh --now` doesn't.
 */
export class HolderUpdate {
  private switching = false;

  constructor(
    /** Asked each time, as the host may have come to run its agents another way. */
    private readonly waiting: () => Waiting | undefined,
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
      /** Whose agents they are, for the log. */
      host: string;
    },
  ) {}

  /** Whether the new version takes over just now. */
  get isSwitching() {
    return this.switching;
  }

  /** To be called again and again. */
  async look(): Promise<void> {
    if (this.switching || this.opts.busy()) return;
    const waiting = this.waiting();
    const since = waiting?.since();
    if (!waiting || since === undefined) return;
    const update = this.opts.renew(since, (pid) => waiting.end(pid));
    if (!update) return;
    this.switching = true;
    const on = isMeatspaceHost(this.opts.host) ? "" : ` on ${this.opts.host}`;
    console.log(`agents: all${on} are quiet, so the new version of what runs them takes over`);
    try {
      await update.renewed;
      console.log(`agents: the new version runs${on}`);
    } finally {
      // Lost either way. Should this server end before it gets here, the next one finds them in the log.
      for (const wakeup of update.lost) this.opts.lost(wakeup);
      waiting.done();
      this.switching = false;
    }
  }
}

/** Ended, but not yet taken note of by its parent: in a container whose first process never does, it stays listed. */
function isZombie(pid: number): boolean {
  try {
    // After the name, which is in brackets and may hold anything.
    return /\) Z [^)]*$/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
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
  for (let there = signal("SIGTERM"); there; there = signal(0) && !isZombie(pid)) {
    if (!killed && Date.now() >= killAt) killed = signal("SIGKILL");
    await new Promise((r) => setTimeout(r, 50));
  }
}
