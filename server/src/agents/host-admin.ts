import { isDeepStrictEqual } from "node:util";
import {
  ClientHostSettings,
  CommandHostSettings,
  type HostCheck,
  type HostInfo,
  type HostSettings,
  type MachineLevel,
} from "@meatspace/shared";
import type { MachineLevels } from "../machines/levels";
import { editSettings, loadSettings } from "../settings";
import type { DetectClis } from "./clis";
import { HostError } from "./host-exec";
import { remoteHost } from "./hosts";
import { type AgentManager, ConflictError, NotFoundError } from "./manager";
import { isMeatspaceHost } from "./off-machine";

/** What HostSettings has, of either kind. */
const SETTINGS = new Set(Object.keys({ ...ClientHostSettings.shape, ...CommandHostSettings.shape }));

/**
 * Admin › Ephemeral environments: the other hosts, kept in settings.json's `hosts` and changed while the server
 * runs. This machine is always there and isn't edited here.
 */
export class HostAdmin {
  constructor(
    private readonly configDir: string,
    private readonly agents: AgentManager,
    private readonly levels: MachineLevels,
    /** Whether any space is on the host. */
    private readonly spacesOn: (host: string) => boolean,
    /** Finds the agent CLIs on a host. */
    private readonly detect: DetectClis = (work) => work.clis(),
    /** Sets a host to how its settings are now, or lets it go once it has none. */
    private readonly apply: (host: string) => void = (host) => {
      const settings = loadSettings(configDir).hosts[host];
      if (settings && !settings.client) agents.setHost(host, remoteHost(settings));
    },
    /** Tries now to reach a host that has the client, rather than when that's next due. */
    private readonly tryNow: (host: string) => Promise<void> = async () => undefined,
  ) {}

  /**
   * Before the host is changed or removed: a machine that was let go is woken, to be told to end what it has of this
   * Meatspace. One that doesn't wake keeps it, as one that's offline does.
   */
  async wake(name: string, next?: HostSettings): Promise<void> {
    const now = loadSettings(this.configDir).hosts[name];
    // Reached the same way, nothing there has to end.
    if (now?.client && next?.client && isDeepStrictEqual(now.prefix, next.prefix)) return;
    await this.agents.wakeHost(name)?.catch(() => undefined);
  }

  list(): HostInfo[] {
    return this.agents
      .hostInfo()
      .map((h) => (isMeatspaceHost(h.name) ? h : { ...h, level: this.levels.ofMachine(h.name) }));
  }

  /** Sets what the host's agents may do. It's no part of how the host is reached, so that goes on as it was. */
  setLevel(name: string, level: MachineLevel): HostInfo {
    if (isMeatspaceHost(name)) throw new ConflictError(`${name} is this machine`);
    this.info(name);
    editSettings(this.configDir, (raw) => {
      const hosts = (raw.hosts ?? {}) as Record<string, Record<string, unknown>>;
      raw.hosts = { ...hosts, [name]: { ...hosts[name], level } };
    });
    this.levels.changed(name);
    return this.info(name);
  }

  /**
   * Adds the host or changes its settings; anything else settings.json has for it (its sleep time and its level) is
   * kept. A new one's agents can only reply. With `onlyNew`, a host of that name already there is refused rather than
   * changed.
   */
  save(
    name: string,
    settings: HostSettings,
    {
      onlyNew = false,
      with: more,
    }: { onlyNew?: boolean; with?: { level: MachineLevel; ownClaudeAccount: boolean } } = {},
  ): HostInfo {
    if (isMeatspaceHost(name)) throw new ConflictError(`${name} is this machine`);
    if (onlyNew && this.agents.hostNames().includes(name)) throw new ConflictError(`there's already a machine ${name}`);
    editSettings(this.configDir, (raw) => {
      const hosts = (raw.hosts ?? {}) as Record<string, Record<string, unknown>>;
      // All of the old way it's reached goes, whichever that was.
      const kept = Object.entries(hosts[name] ?? {}).filter(([key]) => !SETTINGS.has(key));
      const first = !hosts[name] && { level: "replies-only" };
      raw.hosts = { ...hosts, [name]: { ...first, ...Object.fromEntries(kept), ...settings, ...more } };
    });
    this.levels.changed(name);
    this.apply(name);
    return this.info(name);
  }

  /** Fails if the host can't be removed now: a space or an agent session is on it, or it does the background work. */
  removable(name: string) {
    this.info(name);
    if (this.spacesOn(name)) throw new ConflictError(`spaces are on ${name}`);
    if (loadSettings(this.configDir).summaries.host === name)
      throw new ConflictError(
        `${name} does the background work: pick another machine for it in Admin › Summaries & background work first`,
      );
    this.agents.checkUnused(name);
  }

  /** Removes the host; refused while it isn't `removable`. */
  remove(name: string) {
    this.removable(name);
    this.agents.removeHost(name);
    editSettings(this.configDir, (raw) => {
      const { [name]: _, ...rest } = (raw.hosts ?? {}) as Record<string, unknown>;
      raw.hosts = rest;
    });
    this.levels.changed(name);
    this.apply(name);
  }

  /** Starts the host's agent process if it isn't running and, once it runs, finds its agent CLIs. */
  async check(name: string): Promise<HostCheck> {
    await this.tryNow(name);
    await this.agents.reach(name).catch((e) => {
      if (!(e instanceof HostError)) throw e;
    });
    const host = this.info(name);
    const work = this.agents.workOn(name);
    if (!host.connected || !work) return { host, clis: [] };
    try {
      return { host, clis: await this.detect(work, name) };
    } catch (e) {
      if (!(e instanceof HostError)) throw e;
      return { host, clis: [], clisError: e.message };
    }
  }

  private info(name: string): HostInfo {
    const info = this.list().find((h) => h.name === name);
    if (!info) throw new NotFoundError(`no machine ${name}`);
    return info;
  }
}
