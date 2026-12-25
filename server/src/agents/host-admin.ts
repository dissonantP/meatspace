import type { HostCheck, HostInfo, HostSettings } from "@meatspace/shared";
import { LOCAL_HOST } from "@meatspace/shared";
import { editSettings, loadSettings } from "../settings";
import type { DetectClis } from "./clis";
import { HostError } from "./host-exec";
import { type RemoteHostSettings, remoteHost } from "./hosts";
import { type AgentManager, ConflictError, NotFoundError } from "./manager";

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
    /** Sets a host that may have a Meatspace client to how it's reached now; false if there's nothing to reach it by. */
    private readonly apply: (host: string) => boolean = () => false,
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
      const { prefix: _, ...kept } = hosts[name] ?? {};
      raw.hosts = { ...hosts, [name]: { ...kept, ...settings } };
    });
    if (!this.apply(name))
      this.agents.setHost(name, remoteHost(loadSettings(this.configDir).hosts[name] as RemoteHostSettings));
    return this.info(name);
  }

  /** Removes the host; refused while a space or an agent session is on it, unless a client reaches it by itself. */
  remove(name: string) {
    const { client } = this.info(name);
    if (client && !loadSettings(this.configDir).hosts[name])
      throw new ConflictError(`${name} is reached by its client: remove it as a machine`);
    if (!client && this.spacesOn(name)) throw new ConflictError(`spaces are on ${name}`);
    if (!client) this.agents.removeHost(name);
    editSettings(this.configDir, (raw) => {
      const { [name]: _, ...rest } = (raw.hosts ?? {}) as Record<string, unknown>;
      raw.hosts = rest;
    });
    // Its client stays: that's removed as a machine.
    if (client) this.apply(name);
  }

  /** Starts the host's agent process if it isn't running and, once it runs, finds its agent CLIs. */
  async check(name: string): Promise<HostCheck> {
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
