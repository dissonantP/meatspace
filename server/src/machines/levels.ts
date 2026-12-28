import type { AgentSession, MachineLevel } from "@meatspace/shared";
import { hostOf, isMeatspaceHost } from "../agents/off-machine";
import { loadSettings } from "../settings";

type Placed = { host?: string | undefined } | undefined;

/**
 * What the user lets each other machine's agents do (Admin › Hosts), and what follows from it. It goes by the host
 * Meatspace recorded, as isRemote does. Where something runs is isRemote's question; whether it's trusted is this one's.
 */
export class MachineLevels {
  private levels: Record<string, MachineLevel> = {};
  private readonly listeners = new Set<(host: string) => void>();

  /** `read` gives the level of each host there is. */
  constructor(private readonly read: () => Record<string, MachineLevel>) {
    this.levels = read();
  }

  /** Reads them again, after `host` was added, changed or removed. */
  changed(host: string) {
    const before = this.of(host);
    this.levels = this.read();
    if (this.of(host) !== before) for (const listener of this.listeners) listener(host);
  }

  onChange(listener: (host: string) => void) {
    this.listeners.add(listener);
  }

  /** Meatspace's own machine is always `full`; one that isn't set up any more, `isolated`. */
  of(host: string): MachineLevel {
    if (isMeatspaceHost(host)) return "full";
    return Object.hasOwn(this.levels, host) ? (this.levels[host] as MachineLevel) : "isolated";
  }

  /** Whether it may do what an agent on Meatspace's own machine may. */
  trusted(x: Placed): boolean {
    return this.of(hostOf(x)) === "full";
  }

  /** `trusted`, of words kept with the other machine they came from, if they did. */
  trustedFrom(fromHost: string | undefined): boolean {
    return this.trusted(fromHost === undefined ? undefined : { host: fromHost });
  }

  /** Whether other agents may be told what it says without having asked it. */
  heard(x: Placed): boolean {
    const level = this.of(hostOf(x));
    return level === "full" || level === "chat-only";
  }

  /** `heard`, of words kept with the other machine they came from, if they did. */
  heardFrom(fromHost: string | undefined): boolean {
    return this.heard(fromHost === undefined ? undefined : { host: fromHost });
  }

  /** Whether all of `hosts` are heard: those a text has the words of. */
  allHeard(hosts: readonly string[] = []): boolean {
    return hosts.every((host) => this.heard({ host }));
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
    const level = this.of(hostOf(x));
    const not = level === "isolated" ? "send other agents anything, or " : "";
    return `the user's setting for your machine is "${LEVEL_NAMES[level]}", so its agents can't ${not}use Meatspace's API beyond their own space and those below it on their machine`;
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
  levels.of = (host) => (isMeatspaceHost(host) ? "full" : "chat-only");
  return levels;
};
