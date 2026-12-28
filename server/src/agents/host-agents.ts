import { AGENT_CLIS, type AgentCliId } from "@meatspace/shared";
import type { HolderClient } from "./holder/client";
import type { AgentProcess } from "./holder/process";
import type { AgentsApart, Host } from "./hosts";
import type { Runtime } from "./runtime";

export const CLIS = Object.keys(AGENT_CLIS) as AgentCliId[];

/** One agent CLI's process on a host. */
class CliAgents {
  /** While it's starting or running. */
  runtime: Promise<Runtime> | undefined;
  /** The one last started. */
  process: AgentProcess | undefined;
  /** Why it last failed to start, until it does start. */
  startError: string | undefined;
  /** It has started and not exited since. */
  up = false;
  /** Stops it while it's still starting. */
  start: AbortController | undefined;
}

/** What runs the agents of one host, and how that is now. */
export class HostAgents {
  private readonly clis = new Map<AgentCliId, CliAgents>(CLIS.map((cli) => [cli, new CliAgents()]));
  /** What runs its agents, once it was asked for. */
  holder: Promise<HolderClient> | undefined;
  /** That, once it's attached to. */
  attached: HolderClient | undefined;
  /** Why it can't be reached, while its client isn't connected: that goes for every CLI there. */
  clientGone: string | undefined;
  /** Its machine was let go, and what waits there hasn't been told that it's back. */
  rested = false;
  /** Why what runs its agents couldn't be attached to, until it could. */
  holderError: string | undefined;

  constructor(
    readonly name: string,
    public host: Host,
    /** What runs its agents, if that's a process of its own, which goes on without this one. */
    public own: AgentsApart | undefined,
  ) {}

  cli(cli: AgentCliId): CliAgents {
    return this.clis.get(cli) as CliAgents;
  }

  /** An agent process of either CLI is up, and can be reached. */
  get isUp(): boolean {
    return this.clientGone === undefined && this.all.some(({ up }) => up);
  }

  /** Why no agent can be reached, if that's so. */
  get error(): string | undefined {
    if (this.clientGone !== undefined || this.isUp) return this.clientGone;
    if (this.holderError !== undefined) return this.holderError;
    return this.all.map(({ startError }) => startError).find((e) => e !== undefined);
  }

  /** The CLI whose process is starting or running, if either's is. */
  get running(): AgentCliId | undefined {
    return CLIS.find((cli) => this.cli(cli).runtime);
  }

  get isStarting(): boolean {
    return this.all.some(({ start }) => start);
  }

  /** The host is gone, or has its agents run another way: so is what ran them, once its processes were stopped. */
  letGo() {
    const { attached } = this;
    this.attached = undefined;
    this.holder = undefined;
    this.holderError = undefined;
    // One in this process ends by itself, and whoever waits for a start there still hears that it failed.
    if (this.own) attached?.leave();
  }

  /** Forgets the processes, which aren't ended. */
  forgetRuntimes() {
    for (const cli of this.all) {
      cli.runtime = undefined;
      cli.up = false;
    }
  }

  private get all(): CliAgents[] {
    return [...this.clis.values()];
  }
}
