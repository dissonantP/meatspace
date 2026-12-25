import { lifecycle } from "./lifecycle";

/** Something at work that a restart would cut off, as the waiting script's log names it. */
export type Work = { spaceId?: string | undefined; name: string; doing: string };

/** How long the wait outlives the last word from the script that asked for it (it builds after waiting, which takes minutes). */
const LEASE_MS = 10 * 60_000;

/**
 * A restart waiting until no agent is working. The script that will restart the server asks again and again until it's
 * told to go ahead: once nothing works, or at its own time limit. Meanwhile `hold` keeps new work from starting, until
 * the restart, the script calling it off, or no word from it for LEASE_MS.
 */
export class RestartWait {
  private release?: () => void;
  private lease?: NodeJS.Timeout;

  constructor(
    private readonly opts: {
      working: () => Work[];
      /** Keeps new work from starting; returns what lets it start again. */
      hold: () => () => void;
    },
  ) {}

  /** Starts the wait, or carries it on. The space `from` asked for the restart, so its own work isn't waited for. */
  ask({ from, until }: { from?: string | undefined; until: number }): { ready: boolean; working: Work[] } {
    this.release ??= this.opts.hold();
    lifecycle.waiting = true;
    clearTimeout(this.lease);
    this.lease = setTimeout(() => this.end(), LEASE_MS);
    this.lease.unref();
    const working = this.opts.working().filter((w) => !from || w.spaceId !== from);
    return { ready: !working.length || Date.now() >= until, working };
  }

  end() {
    clearTimeout(this.lease);
    lifecycle.waiting = false;
    lifecycle.restarting = false;
    this.release?.();
    this.release = undefined;
  }
}
