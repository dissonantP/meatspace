import { type AgentSession, LOCAL_HOST, type MachineLevel } from "@meatspace/shared";
import { isRemote } from "../agents/off-machine";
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
  of(host: string = LOCAL_HOST): MachineLevel {
    if (host === LOCAL_HOST) return "full";
    return Object.hasOwn(this.levels, host) ? (this.levels[host] as MachineLevel) : "isolated";
  }

  /** Whether it may do what an agent on Meatspace's own machine may. */
  trusted(x: Placed): boolean {
    return this.of(x?.host) === "full";
  }

  /** Whether other agents may be told what it says without having asked it. */
  heard(x: Placed): boolean {
    const level = this.of(x?.host);
    return level === "full" || level === "chat-only";
  }

  /** Whether all of `hosts` are heard: those a text has the words of. */
  allHeard(hosts: readonly string[] = []): boolean {
    return hosts.every((host) => this.heard({ host }));
  }

  /** Whether `caller` may act on what's on `host`: its own machine or Meatspace's, if it's trusted, never a third. */
  mayActOn(caller: Placed, host: string = LOCAL_HOST): boolean {
    return this.trusted(caller) && (host === LOCAL_HOST || host === (caller?.host ?? LOCAL_HOST));
  }

  /** The other machine `caller` may act on, its own, if it is on one that's trusted. */
  ownOther(caller: Placed): string[] {
    const host = caller?.host ?? LOCAL_HOST;
    return host !== LOCAL_HOST && this.trusted(caller) ? [host] : [];
  }

  /** Whether `caller` may act on the space, which can be set to another machine than its agent is still on. */
  mayActOnSpace(
    caller: Placed,
    spaces: { get(id: string): { settings: { host?: string | undefined } } },
    agents: { ofSpace(id: string): AgentSession | undefined },
    id: string,
  ): boolean {
    return this.mayActOn(caller, spaces.get(id).settings.host) && this.mayActOn(caller, agents.ofSpace(id)?.host);
  }

  /** Why an agent on `host` can't use what only trusted ones may, if it can't. */
  notApi(x: Placed): string | undefined {
    if (this.trusted(x)) return undefined;
    const level = this.of(x?.host);
    const not = level === "isolated" ? "send other agents anything, use Meatspace's API" : "use Meatspace's API";
    return `the user's setting for your machine is "${LEVEL_NAMES[level]}", so its agents can't ${not} or manage spaces`;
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
  levels.of = (host = LOCAL_HOST) => (isRemote({ host }) ? "chat-only" : "full");
  return levels;
};
