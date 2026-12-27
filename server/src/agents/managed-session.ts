import type { AgentCliId, AgentSession } from "@meatspace/shared";
import { BackgroundWork } from "./background";
import type { Briefing } from "./manager";
import type { Runtime } from "./runtime";
import type { LiveSession } from "./session";
import type { SteerSent } from "./take-over";
import { TurnTracker } from "./turn";

/** A loaded session, with the process that hosts it. */
export type Loaded = {
  live: LiveSession;
  runtime: Runtime;
  host: string;
  cli: AgentCliId;
  /** The number of the last event of the holder's that was handled. */
  handled?: number;
  /** Context no prompt has taken yet. */
  context?: string | undefined;
  /** The agent is on low effort for a fast turn, not on the session's own. */
  lowered?: boolean;
  /** Its own effort is being put back. */
  restoring?: Promise<void> | undefined;
  /** It was loaded by a server that gave it other tools, hooks or instructions than this one would. */
  outdated?: boolean;
  /** What the server before this one sent into the turn without knowing yet whether the agent took it, by command. */
  steers?: Map<string, SteerSent>;
};

/** The briefing a session's next prompt will carry, being written or written; `previous`, the one before it, stands in meanwhile. */
export type PreparedBriefing = {
  briefing?: Briefing | undefined;
  done: boolean;
  written: Promise<Briefing | undefined>;
  previous?: Briefing | undefined;
};

/** All that's known of one session beyond its record in the registry: where it is, its turn and its background work. */
export class ManagedSession {
  /** Set from the start of a load, so the replayed updates reach it. */
  loaded: Loaded | undefined;
  /** The load that's running. */
  loading: Promise<LiveSession> | undefined;
  /**
   * The server before this one left it loaded, and what runs its machine's agents hasn't been attached to since: it may
   * still be at work there. `running`: it was in a turn.
   */
  held: { running: boolean } | undefined;
  /** Why and when it died, until it's reopened. */
  dead: Pick<AgentSession, "error" | "crash"> | undefined;
  /** Put to sleep (or shown while asleep): kept so its watchers stay on it, with its close in the agent, which a wake waits for. */
  asleep: { live: LiveSession; closed: Promise<void> } | undefined;
  /** Its chat from the activity log, shown while it's being loaded (after a restart) or crashed; a load takes this view over. */
  preview: LiveSession | undefined;
  /** When it last had input (created, loaded, prompted, answered) or ended a turn, while it's loaded. */
  lastInput: number | undefined;
  prepared: PreparedBriefing | undefined;
  /** Its next prompt's briefing is being written: another prompt is refused meanwhile. */
  briefing = false;
  readonly turn = new TurnTracker((hooked) => this.loaded?.live.showOwnTurn(hooked));
  work = new BackgroundWork();
  /** When the agent has itself woken (ms), which only its process knows of. */
  wakesAt: number | undefined;
  /** When it asked for that (ms). */
  wakeSetAt: number | undefined;

  constructor(readonly id: string) {}

  /** It isn't loaded any more, and what ran in its process is gone with it. */
  unload() {
    this.turn.end();
    this.work = new BackgroundWork();
    this.wakesAt = undefined;
    this.wakeSetAt = undefined;
    this.loaded = undefined;
    this.lastInput = undefined;
  }
}
