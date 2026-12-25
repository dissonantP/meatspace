import { homedir } from "node:os";
import { type AgentCliId, type AgentCliStatus, isReady, LOCAL_HOST, type Terminal } from "@meatspace/shared";
import type { TerminalBackend } from "../terminals/backend";
import { detectClis } from "./clis";
import type { CommandPrefix } from "./host-exec";
import { type AgentManager, NotFoundError } from "./manager";

/** Each agent CLI's own login command. */
const LOGIN_COMMANDS: Record<AgentCliId, readonly string[]> = {
  claude: ["claude", "auth", "login"],
  // The device code flow: the machine has no browser to open.
  codex: ["codex", "login", "--device-auth"],
};

/** How often a login terminal is looked at, to see whether it has ended. */
const WATCH_MS = 2000;

export type AgentLoginsOptions = {
  terminals: TerminalBackend;
  agents: AgentManager;
  /** Finds the agent CLIs on the host `prefix` reaches (./clis.ts); tests pass a fake. */
  detect?: (prefix: CommandPrefix) => Promise<AgentCliStatus[]>;
  watchMs?: number;
};

/**
 * Agent CLI logins: a terminal running a CLI's own login command, and checking whether the CLI on
 * a host is logged in, which lets the sessions that waited for it there go on (AgentManager.loginRestored).
 */
export class AgentLogins {
  private readonly detect: (prefix: CommandPrefix) => Promise<AgentCliStatus[]>;
  constructor(private readonly opts: AgentLoginsOptions) {
    this.detect = opts.detect ?? detectClis;
  }

  /**
   * Opens a terminal in the space `spaceId` running `cli`'s login on `host`: this machine's with
   * the server's own PATH (the one detection found the CLI on), another host's through its prefix.
   * When the terminal ends, the login is checked.
   */
  async open(cli: AgentCliId, spaceId: string, host = LOCAL_HOST): Promise<Terminal> {
    const prefix = this.prefix(host);
    const login = LOGIN_COMMANDS[cli];
    const argv = prefix.length ? [...prefix, ...login] : ["env", `PATH=${process.env.PATH ?? ""}`, ...login];
    // Run as a program rather than in a shell, as a terminal on another host is.
    const terminal = await this.opts.terminals.spawn({ spaceId, cwd: homedir(), remote: { argv } });
    this.checkWhenEnded(terminal.id, host);
    return terminal;
  }

  /**
   * The agent CLIs on `host`; the sessions waiting for one that's ready go on. Codex's own login status
   * says logged in while its token is dead, so a `periodic` check doesn't take its word: its waiting turns
   * run again after a login, or a check the user asks for.
   */
  async check(host = LOCAL_HOST, { periodic = false } = {}): Promise<AgentCliStatus[]> {
    const clis = await this.detect(this.prefix(host));
    for (const cli of clis.filter(isReady)) {
      if (!periodic || cli.id !== "codex") this.opts.agents.loginRestored(host, cli.id);
    }
    return clis;
  }

  /** Whether an agent CLI is ready on `host` (after a check, as `check` does). */
  async ready(host = LOCAL_HOST): Promise<boolean> {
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

  private prefix(host: string): CommandPrefix {
    const prefix = this.opts.agents.prefixOf(host);
    if (!prefix) throw new NotFoundError(`${host} has no command prefix in settings, so nothing can run there`);
    return prefix;
  }

  private checkWhenEnded(terminalId: string, host: string) {
    const look = async () => {
      if (await this.opts.terminals.get(terminalId).catch(() => null)) return later();
      await this.check(host).catch((e) => console.error(`checking the login on ${host}:`, e));
    };
    const later = () => setTimeout(look, this.opts.watchMs ?? WATCH_MS).unref();
    later();
  }
}
