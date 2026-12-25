import { existsSync } from "node:fs";
import type { Terminal } from "@meatspace/shared";
import {
  type AttachOptions,
  type SpawnOptions,
  type TerminalBackend,
  TerminalRequestError,
  type TerminalStream,
} from "../backend";

type FakeTerminal = Terminal & { screen: string; viewers: Set<AttachOptions> };

/**
 * An in-memory TerminalBackend for tests. Each terminal echoes its input; its "screen" is all
 * output so far, painted in full on every attach, as herdr-core does.
 */
export class FakeTerminalBackend implements TerminalBackend {
  private readonly terminals = new Map<string, FakeTerminal>();
  private next = 1;

  /** The program each terminal on another host was started with, by id. */
  readonly remoteArgv = new Map<string, string[]>();

  async spawn({ spaceId, name, cwd, remote }: SpawnOptions): Promise<Terminal> {
    if (!remote && !existsSync(cwd)) throw new TerminalRequestError(`no folder ${cwd}`);
    const t: FakeTerminal = {
      id: `t${this.next++}`,
      name: name ?? "",
      cwd,
      foreground: remote ? "" : "sh",
      cols: 80,
      rows: 24,
      spaceId,
      screen: "$ ",
      viewers: new Set(),
    };
    this.terminals.set(t.id, t);
    if (remote) this.remoteArgv.set(t.id, remote.argv);
    return view(t);
  }

  async rename(id: string, name: string): Promise<boolean> {
    const t = this.terminals.get(id);
    if (t) t.name = name;
    return t !== undefined;
  }

  async list(spaceId?: string): Promise<Terminal[]> {
    return [...this.terminals.values()].map(view).filter((t) => spaceId === undefined || t.spaceId === spaceId);
  }

  async get(id: string): Promise<Terminal | null> {
    const t = this.terminals.get(id);
    return t ? view(t) : null;
  }

  attach(id: string, opts: AttachOptions): TerminalStream {
    const t = this.terminals.get(id);
    let open = t !== undefined;
    const close = (reason: string, ended: boolean) => {
      if (!open) return;
      open = false;
      t?.viewers.delete(opts);
      opts.onClose(reason, ended);
    };
    if (!t) queueMicrotask(() => opts.onClose("no such terminal", true));
    else {
      t.viewers.add(opts);
      queueMicrotask(() => opts.onData(new TextEncoder().encode(t.screen)));
    }
    return {
      write: (bytes) => {
        if (!open || !t) return;
        const text = new TextDecoder().decode(bytes);
        t.screen += text;
        for (const v of t.viewers) v.onData(bytes);
      },
      resize: (cols, rows) => {
        if (t) Object.assign(t, { cols, rows });
      },
      close: () => close("closed", false),
    };
  }

  async kill(id: string): Promise<boolean> {
    const t = this.terminals.get(id);
    this.terminals.delete(id);
    for (const v of t?.viewers ?? []) v.onClose("the terminal ended", true);
    return t !== undefined;
  }
}

const view = ({ screen: _, viewers: __, ...t }: FakeTerminal): Terminal => t;
