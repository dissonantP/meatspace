import { type AgentCliId, type AgentCliStatus, HOME_SPACE_ID, isReady, type Terminal } from "@meatspace/shared";
import type { HostWork } from "../hosts/work";
import type { TerminalBackend } from "../terminals/backend";
import type { DetectClis } from "./clis";
import { HostError } from "./host-exec";
import { type AgentManager, NotFoundError } from "./manager";
import { meatspaceHost } from "./off-machine";

/** How often a login terminal is looked at, to see whether it has ended. */
const WATCH_MS = 2000;

export type AgentLoginsOptions = {
  terminals: TerminalBackend;
  agents: AgentManager;
  /** Finds the agent CLIs on a host; tests pass a fake. */
  detect?: DetectClis;
  watchMs?: number;
  /** Whether the login Claude uses on the machine is this one's (see ../machines/account-share.ts). */
  borrows?: (host: string) => boolean;
};

/**
 * Agent CLI logins: a terminal running a CLI's own login command, and checking whether the CLI on
 * a host is logged in, which lets the sessions that waited for it there go on (AgentManager.loginRestored).
 */
export class AgentLogins {
  private readonly detect: DetectClis;
  constructor(private readonly opts: AgentLoginsOptions) {
    this.detect = opts.detect ?? ((work) => work.clis());
  }

  /**
   * Opens a terminal in the space `spaceId` running `cli`'s login on `host`, or here if that's whose login it uses. When
   * it ends, the login is checked.
   */
  async open(cli: AgentCliId, spaceId: string, host = meatspaceHost()): Promise<Terminal> {
    if (cli === "claude" && this.opts.borrows?.(host)) return this.open(cli, HOME_SPACE_ID);
    const terminal = await this.opts.terminals.spawn({ spaceId, ...this.work(host).login(cli) });
    this.checkWhenEnded(terminal.id, host);
    return terminal;
  }

  /**
   * The agent CLIs on `host`; the sessions waiting for one that's ready go on. Codex can read as ready
   * with a dead token while ChatGPT can't be asked (./codex-login.ts), so a `periodic` check doesn't take
   * that for a login: its waiting turns run again after a login, or a check the user asks for. Nor for Claude on a
   * machine that uses this one's login: it says it's logged in there also once that has run out.
   */
  async check(host = meatspaceHost(), { periodic = false } = {}): Promise<AgentCliStatus[]> {
    const clis = await this.detect(this.work(host), host);
    for (const cli of clis.filter(isReady)) {
      const unsure = cli.id === "codex" || this.opts.borrows?.(host);
      if (!periodic || !unsure) this.opts.agents.loginRestored(host, cli.id);
    }
    return clis;
  }

  /** Whether an agent CLI is ready on `host` (after a check, as `check` does). */
  async ready(host = meatspaceHost()): Promise<boolean> {
    return (await this.check(host)).some(isReady);
  }

  /** Checks every host that has sessions waiting for a login (the server's periodic check). */
  async checkWaiting(): Promise<void> {
    await Promise.all(
      [...this.opts.agents.hostsWaitingForLogin()].map((host) =>
        this.check(host, { periodic: true }).catch((e) => console.error(`checking the login on ${host}:`, e)),
      ),
    );
  }

  private work(host: string): HostWork {
    const work = this.opts.agents.workOn(host);
    if (!work) throw new NotFoundError(`${host} has no command prefix in settings, so nothing can run there`);
    return work;
  }

  private checkWhenEnded(terminalId: string, host: string) {
    const look = async () => {
      // One on a machine that's away for a moment goes on there.
      const open = this.opts.terminals.get(terminalId).catch((e) => e instanceof HostError);
      if (await open) return later();
      await this.check(host).catch((e) => console.error(`checking the login on ${host}:`, e));
    };
    const later = () => setTimeout(look, this.opts.watchMs ?? WATCH_MS).unref();
    later();
  }
}
