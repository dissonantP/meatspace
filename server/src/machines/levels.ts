import type { AgentSession, MachineLevel } from "@meatspace/shared";
import {
  hostIn,
  hostOf,
  isLinkedOrigin,
  isMeatspaceHost,
  type LinkOrigin,
  readLinkOrigin,
  readOrigin,
} from "../agents/off-machine";
import { loadSettings } from "../settings";
import type { SpaceLevels } from "./space-levels";

/** A space or an agent's session, on a machine. With no space, it's the machine's level that counts. */
type Placed = { host?: string | undefined; spaceId?: string | undefined } | undefined;

/** From the least a machine's agents may do to the most. */
const RANK: Record<MachineLevel, number> = { isolated: 0, "replies-only": 1, "chat-only": 2, full: 3 };

/**
 * What the user lets the agents on each other machine do (Admin › Ephemeral environments), or those of one space there (its settings),
 * and what follows from it. It goes by the host and space Meatspace recorded, as isRemote does. Where something runs is
 * isRemote's question; whether it's trusted is this one's.
 */
export class MachineLevels {
  private levels: Record<string, MachineLevel> = {};
  /** What the links between Meatspaces say (see linked/links.ts), where there are any. */
  links:
    | {
        of: (origin: LinkOrigin) => { name: string; way: { kind: string; machine?: string } } | undefined;
        level: (origin: LinkOrigin) => MachineLevel;
        named: (origin: LinkOrigin) => string;
      }
    | undefined;
  private readonly listeners = new Set<(host: string) => void>();

  /** `read` gives the level of each host there is, `spaces` those of spaces with their own. */
  constructor(
    private readonly read: () => Record<string, MachineLevel>,
    private readonly spaces?: SpaceLevels,
  ) {
    this.levels = read();
    spaces?.onChange((host) => this.tell(host));
  }

  /** Reads them again, after `host` was added, changed or removed. */
  changed(host: string) {
    const before = this.ofMachine(host);
    this.levels = this.read();
    if (!isMeatspaceHost(host) && !Object.hasOwn(this.levels, host)) this.spaces?.leave({ removed: host });
    if (this.ofMachine(host) !== before) this.tell(host);
  }

  /** Says the level of the host or link origin may be another than before. */
  tell(host: string) {
    for (const listener of this.listeners) listener(host);
  }

  onChange(listener: (host: string) => void) {
    this.listeners.add(listener);
  }

  /** Meatspace's own machine is always `full`; one that isn't set up any more, `isolated`. */
  ofMachine(host: string): MachineLevel {
    if (isMeatspaceHost(host)) return "full";
    if (isLinkedOrigin(host)) return this.ofLinked(host);
    return Object.hasOwn(this.levels, host) ? (this.levels[host] as MachineLevel) : "isolated";
  }

  /**
   * The level of a linked Meatspace's words is its link's; one that was added as a machine counts for nothing while
   * that machine is isolated.
   */
  private ofLinked(host: string): MachineLevel {
    const origin = readLinkOrigin(host);
    if (!origin || !this.links) return "isolated";
    const way = this.links.of(origin)?.way;
    const machine = way?.kind === "client" ? way.machine : "machine" in origin ? origin.machine : undefined;
    if (machine !== undefined && this.ofMachine(machine) === "isolated") return "isolated";
    return this.links.level(origin);
  }

  /** How an agent is told whose words a linked origin's are. */
  linkedName(host: string): string {
    const origin = readLinkOrigin(host);
    return (origin && this.links?.named(origin)) || "another Meatspace";
  }

  /** The user's name for the link a linked origin came over, as the App shows it. */
  linkNameOf(host: string): string {
    const origin = readLinkOrigin(host);
    return (origin && this.links?.of(origin)?.name) || "another Meatspace";
  }

  /**
   * The level of a space or session: the space's own on that machine, if it has one, else the machine's. Once the space
   * has left the machine, its own only holds if it allows less, so what it said there is never trusted more for that.
   */
  of(x: Placed): MachineLevel {
    return this.ownOf(x) ?? this.ofMachine(hostOf(x));
  }

  /** The space's own level, if it has one that counts. */
  ownOf(x: Placed): MachineLevel | undefined {
    const host = hostOf(x);
    // Nothing is left of a machine that was removed, or to say about Meatspace's.
    if (isMeatspaceHost(host) || !Object.hasOwn(this.levels, host) || !x?.spaceId) return undefined;
    const own = this.spaces?.get(x.spaceId, host);
    if (!own || (own.left && RANK[own.level] > RANK[this.ofMachine(host)])) return undefined;
    return own.level;
  }

  /**
   * Who said what's kept with `origin` when it was said in the space `spaceId`: what names only the machine (a command's
   * output) is that space's where the space may do less than the machine.
   */
  originIn(origin: string, spaceId: string | undefined): string {
    const { host, spaceId: named } = readOrigin(origin);
    return !named && spaceId && this.belowMachine({ host, spaceId }) ? `${host}/${spaceId}` : origin;
  }

  /** Gives a space a level of its own on the machine it's on, or with none takes it back. Only the user's to ask for. */
  setOwn({ spaceId, host }: { spaceId: string; host: string }, level: MachineLevel | undefined) {
    this.spaces?.set(spaceId, host, level);
  }

  /** `of`, for words kept with who said them (see originOf). */
  ofOrigin(origin: string | undefined): MachineLevel {
    return this.of(origin === undefined ? undefined : readOrigin(origin));
  }

  /** Whether its level is its space's own, not its machine's. */
  isOwn(x: Placed): boolean {
    return this.ownOf(x) !== undefined;
  }

  /** How it's named to the agent whose level it is, and of another agent's. */
  whose(x: Placed): string {
    return this.isOwn(x) ? "your space" : "your machine";
  }

  /** Whether `x` may do no more than `than` may. */
  within(x: Placed, than: Placed): boolean {
    return RANK[this.of(x)] <= RANK[this.of(than)];
  }

  /** Whether it may do less than its machine's agents may. */
  belowMachine(x: Placed): boolean {
    return RANK[this.of(x)] < RANK[this.ofMachine(hostOf(x))];
  }

  /**
   * Whether words are as good to a reader as its own machine's: written on the same machine by one that may do no less
   * than the reader. Both are origins (see originOf), so Meatspace's machine names no one.
   */
  sameSide(reader: string | undefined, from: string | undefined): boolean {
    if (from === undefined || reader === undefined) return from === reader;
    return hostIn(from) === hostIn(reader) && RANK[this.ofOrigin(reader)] <= RANK[this.ofOrigin(from)];
  }

  /** Whether it may do what an agent on Meatspace's own machine may. */
  trusted(x: Placed): boolean {
    return this.of(x) === "full";
  }

  /** `trusted`, of words kept with who said them, if that was on another machine. */
  trustedFrom(origin: string | undefined): boolean {
    return this.ofOrigin(origin) === "full";
  }

  /** Whether other agents may be told what it says without having asked it. */
  heard(x: Placed): boolean {
    return RANK[this.of(x)] >= RANK["chat-only"];
  }

  /** `heard`, of words kept with who said them, if that was on another machine. */
  heardFrom(origin: string | undefined): boolean {
    return this.heard(origin === undefined ? undefined : readOrigin(origin));
  }

  /** Whether all of `origins` are heard: those a text has the words of. */
  allHeard(origins: readonly string[] = []): boolean {
    return origins.every((origin) => this.heardFrom(origin));
  }

  /** Whether `caller` may act on what's on `host`: its own machine or Meatspace's, if it's trusted, never a third. */
  mayActOn(caller: Placed, host: string): boolean {
    return this.trusted(caller) && (isMeatspaceHost(host) || host === hostOf(caller));
  }

  /** The other machine `caller` may act on, its own, if it is on one that's trusted. */
  ownOther(caller: Placed): string[] {
    const host = hostOf(caller);
    return !isMeatspaceHost(host) && this.trusted(caller) ? [host] : [];
  }

  /** Whether `caller` may act on the space, which can be set to another machine than its agent is still on. */
  mayActOnSpace(
    caller: Placed,
    spaces: { get(id: string): { settings: { host?: string | undefined } } },
    agents: { ofSpace(id: string): AgentSession | undefined },
    id: string,
  ): boolean {
    const agent = agents.ofSpace(id);
    return this.mayActOn(caller, hostOf(spaces.get(id).settings)) && (!agent || this.mayActOn(caller, hostOf(agent)));
  }

  /** Why an agent on `host` can't use what only trusted ones may, if it can't. */
  notApi(x: Placed): string | undefined {
    if (this.trusted(x)) return undefined;
    const level = this.of(x);
    const not = level === "isolated" ? "send other agents anything, or " : "";
    const who = this.isOwn(x) ? "you" : "its agents";
    return `the user's setting for ${this.whose(x)} is "${LEVEL_NAMES[level]}", so ${who} can't ${not}use Meatspace's API beyond ${this.isOwn(x) ? "your" : "their"} own space and those below it on ${this.isOwn(x) ? "your" : "their"} machine`;
  }
}

/** What each level is called in the UI. */
export const LEVEL_NAMES: Record<MachineLevel, string> = {
  isolated: "Isolated",
  "replies-only": "Replies only",
  "chat-only": "Chat only",
  full: "Full access",
};

/** Each host's level, from settings.json. */
export const levelsIn = (configDir: string): Record<string, MachineLevel> =>
  Object.fromEntries(Object.entries(loadSettings(configDir).hosts).map(([name, { level }]) => [name, level]));

/** For what runs without other machines, e.g. most tests: those there are can chat only. */
export const chatOnly = () => {
  const levels = new MachineLevels(() => ({}));
  levels.ofMachine = (host) => (isMeatspaceHost(host) ? "full" : "chat-only");
  return levels;
};
