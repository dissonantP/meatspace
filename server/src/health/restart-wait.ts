import type { Hold } from "../chain/chain";
import { lifecycle } from "./lifecycle";

/** Something at work that a restart would cut off, as the waiting script's log names it. */
export type Work = { spaceId?: string | undefined; name: string; doing: string };

/** Where agents that go on without the server stay with the next one. */
export type Keeps = { here: boolean; elsewhere: boolean };

type Ask = {
  from?: string | undefined;
  until: number;
  keepsAgents?: boolean | undefined;
  keepsElsewhere?: boolean | undefined;
};

/** How long the wait outlives the last word from the script that asked for it (it builds after waiting, which takes minutes). */
const LEASE_MS = 10 * 60_000;

/**
 * How long new work is held back at the wait's start, for what's running to finish, and again before its time limit,
 * so the restart cuts off little. Not in between: what's held may be what an agent needs another to do before it can
 * finish. deploy.sh's second wait, after the build, is no longer than this, so it holds throughout.
 */
export const HOLD_MS = 5 * 60_000;

/**
 * A restart waiting until no agent is working. The script that will restart the server asks again and again until it's
 * told to go ahead: once nothing works, or at its own time limit. `hold` keeps new work from starting for HOLD_MS at
 * either end of the wait, and from the go-ahead until the restart. It all ends with the script calling it off, or no
 * word from it for LEASE_MS.
 */
export class RestartWait {
  private held?: Hold | undefined;
  /** The spaces with work the restart waits for, as last asked; none once it may go ahead. */
  private waitsFor = new Set<string>();
  private lease?: NodeJS.Timeout;
  private since?: number;

  constructor(
    private readonly opts: {
      /** The agents a restart leaves running don't count. */
      working: (keeps: Keeps) => Work[];
      /** Keeps new work from starting, but for what a space with work that the restart waits for needs (see Chain.hold). */
      hold: (waitsFor: (spaceId: string) => boolean) => Hold;
    },
  ) {}

  /**
   * Starts the wait, or carries it on. The space `from` asked for the restart, so its own work isn't waited for.
   * `keepsAgents`: what runs this machine's agents isn't restarted. `keepsElsewhere`: the next server can talk to what
   * runs those of other machines, which a restart here doesn't touch; left out by a script from before it asked.
   */
  ask({ from, until, keepsAgents = false, keepsElsewhere = keepsAgents }: Ask): {
    ready: boolean;
    working: Work[];
  } {
    clearTimeout(this.lease);
    this.lease = setTimeout(() => this.end(), LEASE_MS);
    this.lease.unref();
    const working = this.opts
      .working({ here: keepsAgents, elsewhere: keepsElsewhere })
      .filter((w) => !from || w.spaceId !== from);
    const now = Date.now();
    this.since ??= now;
    const ready = !working.length || now >= until;
    const before = this.waitsFor;
    this.waitsFor = new Set(ready ? [] : working.flatMap((w) => w.spaceId ?? []));
    const changed = before.size !== this.waitsFor.size || [...before].some((id) => !this.waitsFor.has(id));
    if (!ready && now - this.since >= HOLD_MS && until - now >= HOLD_MS) this.letGo();
    else if (!this.held) this.held = this.opts.hold((spaceId) => this.waitsFor.has(spaceId));
    else if (changed) this.held.changed();
    const spaces = new Map(
      working.map(({ spaceId, name }) => [spaceId ?? name, { ...(spaceId && { spaceId }), name }]),
    );
    lifecycle.waiting = { until, working: ready ? [] : [...spaces.values()] };
    return { ready, working };
  }

  /** Whether new work is held back now. */
  get holding() {
    return !!this.held;
  }

  private letGo() {
    this.held?.release();
    this.held = undefined;
  }

  end() {
    clearTimeout(this.lease);
    this.since = undefined;
    this.waitsFor = new Set();
    lifecycle.waiting = undefined;
    lifecycle.restarting = false;
    this.letGo();
  }
}
