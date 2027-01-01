import type { Terminal } from "@meatspace/shared";
import {
  type AttachOptions,
  type SpawnOptions,
  type TerminalBackend,
  TerminalRequestError,
  type TerminalStream,
} from "../backend";
import { HcClient, HcError, type WireTerminal } from "./client";

/** The label that marks a terminal as meatspace's; only those are listed, attached or killed. */
export const OWNER_LABEL = "meatspace.terminal";
/** The label holding the space a terminal belongs to; terminals from before spaces have none, and aren't listed. */
export const SPACE_LABEL = "meatspace.space";
/** The label holding a terminal's name (herdr-core's own names can't change, and allow only a few characters). */
export const NAME_LABEL = "meatspace.name";
/** The label holding the folder a shell on another host started in (the core sees only the program reaching it). */
export const REMOTE_CWD_LABEL = "meatspace.remote-cwd";

const toTerminal = (t: WireTerminal, spaceId: string): Terminal => {
  const remoteCwd = t.labels[REMOTE_CWD_LABEL];
  return {
    id: t.address,
    name: t.labels[NAME_LABEL] ?? t.name,
    cwd: remoteCwd ?? (t.foreground?.cwd || t.cwd),
    foreground: remoteCwd === undefined ? (t.foreground?.name ?? "") : "",
    ...(remoteCwd !== undefined && { remote: true }),
    cols: t.cols,
    rows: t.rows,
    spaceId,
    // Its process here (for a terminal on another host, the command that reaches it).
    ...(t.pid ? { pid: t.pid } : {}),
  };
};

/** The terminal, if it's one of ours: live, marked as meatspace's, and in a space. */
function ours(t: WireTerminal): Terminal | null {
  const spaceId = t.labels[SPACE_LABEL];
  return t.state === "live" && t.labels[OWNER_LABEL] === "1" && spaceId ? toTerminal(t, spaceId) : null;
}

/** Shells held by herdr-core (the hc session-holder), so they outlive meatspace. */
export class HerdrCoreBackend implements TerminalBackend {
  private readonly client: HcClient;

  /** `start`: starts a core that isn't running; without it, one is the user's to start. */
  constructor(
    socketPath: string,
    private readonly start?: () => Promise<void>,
  ) {
    this.client = new HcClient(socketPath);
  }

  /** Runs a call to the core, starting the core first if nothing answers at its socket. */
  private async reach<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      // Its socket is missing or refuses: the call never left, so it can go again.
      const { code } = e as NodeJS.ErrnoException;
      if (!this.start || (code !== "ENOENT" && code !== "ECONNREFUSED")) throw e;
      await this.start();
      return call();
    }
  }

  async spawn({ spaceId, name, cwd, remote }: SpawnOptions): Promise<Terminal> {
    try {
      const labels = {
        [OWNER_LABEL]: "1",
        [SPACE_LABEL]: spaceId,
        ...(name && { [NAME_LABEL]: name }),
        ...(remote && { [REMOTE_CWD_LABEL]: cwd }),
      };
      const shell = remote ? { argv: remote.argv, labels } : { cwd, labels };
      return toTerminal(await this.reach(() => this.client.runShell(shell)), spaceId);
    } catch (e) {
      // The core's own refusals (a taken name, a folder that isn't there) are the caller's to fix.
      if (e instanceof HcError) throw new TerminalRequestError(e.message);
      throw e;
    }
  }

  async list(spaceId?: string): Promise<Terminal[]> {
    const all = (await this.reach(() => this.client.listTerminals())).flatMap((t) => ours(t) ?? []);
    return all.filter((t) => spaceId === undefined || t.spaceId === spaceId);
  }

  async get(id: string): Promise<Terminal | null> {
    try {
      const t = await this.reach(() => this.client.getTerminal(id));
      return ours(t);
    } catch (e) {
      // The core refusing the id at all (`not_found`, or `machine_unknown` for `x/y`) means no such terminal.
      if (e instanceof HcError) return null;
      throw e;
    }
  }

  attach(id: string, opts: AttachOptions): TerminalStream {
    // Check it is ours before attaching; input and resizes made meanwhile wait, as the client's do.
    const pending: ((s: TerminalStream) => void)[] = [];
    let stream: TerminalStream | null = null;
    let closed = false;
    const use = (f: (s: TerminalStream) => void) => (stream ? f(stream) : pending.push(f));
    this.get(id).then(
      (t) => {
        if (closed) return;
        if (!t) return opts.onClose("no such terminal", true);
        stream = this.client.attach(id, opts);
        for (const f of pending.splice(0)) f(stream);
      },
      (e) => !closed && opts.onClose(e instanceof Error ? e.message : String(e), false),
    );
    return {
      write: (bytes) => use((s) => s.write(bytes)),
      resize: (cols, rows) => use((s) => s.resize(cols, rows)),
      close: () => {
        closed = true;
        stream?.close();
      },
    };
  }

  async rename(id: string, name: string): Promise<boolean> {
    if (!(await this.get(id))) return false;
    try {
      await this.client.labelTerminal(id, { [NAME_LABEL]: name });
      return true;
    } catch (e) {
      if (e instanceof HcError && e.kind === "not_found") return false;
      throw e;
    }
  }

  async kill(id: string): Promise<boolean> {
    if (!(await this.get(id))) return false;
    try {
      await this.client.killTerminal(id);
      return true;
    } catch (e) {
      // It ended between the check and the kill.
      if (e instanceof HcError && e.kind === "not_found") return false;
      throw e;
    }
  }
}
