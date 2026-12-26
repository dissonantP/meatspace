import {
  ClientHostSettings,
  CommandHostSettings,
  type HostCheck,
  type HostInfo,
  type HostSettings,
  LOCAL_HOST,
} from "@meatspace/shared";
import { editSettings, loadSettings } from "../settings";
import type { DetectClis } from "./clis";
import { HostError } from "./host-exec";
import { remoteHost } from "./hosts";
import { type AgentManager, ConflictError, NotFoundError } from "./manager";

/** What HostSettings has, of either kind. */
const SETTINGS = new Set(Object.keys({ ...ClientHostSettings.shape, ...CommandHostSettings.shape }));

/**
 * Admin › Hosts: the other hosts, kept in settings.json's `hosts` and changed while the server
 * runs. This machine is always there and isn't edited here.
 */
export class HostAdmin {
  constructor(
    private readonly configDir: string,
    private readonly agents: AgentManager,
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

  list(): HostInfo[] {
    return this.agents.hostInfo();
  }

  /**
   * Adds the host or changes its settings; anything else settings.json has for it (its sleep time)
   * is kept. With `onlyNew`, a host of that name already there is refused rather than changed.
   */
  save(name: string, settings: HostSettings, { onlyNew = false } = {}): HostInfo {
    if (name === LOCAL_HOST) throw new ConflictError(`${LOCAL_HOST} is this machine`);
    if (onlyNew && this.agents.hostNames().includes(name)) throw new ConflictError(`there's already a host ${name}`);
    editSettings(this.configDir, (raw) => {
      const hosts = (raw.hosts ?? {}) as Record<string, Record<string, unknown>>;
      // All of the old way it's reached goes, whichever that was.
      const kept = Object.entries(hosts[name] ?? {}).filter(([key]) => !SETTINGS.has(key));
      raw.hosts = { ...hosts, [name]: { ...Object.fromEntries(kept), ...settings } };
    });
    this.apply(name);
    return this.info(name);
  }

  /** Removes the host; refused while a space or an agent session is on it. */
  remove(name: string) {
    this.info(name);
    if (this.spacesOn(name)) throw new ConflictError(`spaces are on ${name}`);
    this.agents.removeHost(name);
    editSettings(this.configDir, (raw) => {
      const { [name]: _, ...rest } = (raw.hosts ?? {}) as Record<string, unknown>;
      raw.hosts = rest;
    });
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
    const info = this.agents.hostInfo().find((h) => h.name === name);
    if (!info) throw new NotFoundError(`no host ${name}`);
    return info;
  }
}
