import type { Terminal } from "@meatspace/shared";
import { z } from "zod";
import type { AttachOptions, SpawnOptions, TerminalBackend, TerminalStream } from "../terminals/backend";
import { AnswerError, type AnswerLimits } from "./link";
import type { Machines } from "./machines";
import { MachineTerminal, type MachineTerminalChange, type MachineTerminalRequest } from "./terminals-api";
import { asHere } from "./work-api";

const Nothing = z.undefined();

/** A terminal's id here: `<machine>~<its id there>`. No machine's name, nor any id herdr-core gives, has a `~`. */
const idOf = (machine: string, id: string) => `${machine}~${id}`;
function parts(id: string): { machine: string; there: string } | undefined {
  const at = id.indexOf("~");
  if (at < 0) return undefined;
  const there = id.slice(at + 1);
  return z.uuid().safeParse(there).success ? { machine: id.slice(0, at), there } : undefined;
}

/** The machine whose client holds the terminal, going by its id alone, if it's another one's. */
export const heldBy = (id: string) => parts(id)?.machine;

/** How long a machine may take to list its terminals: the user waits for all of them. */
const LIST: AnswerLimits = { bytes: 256 * 1024, ms: 3000 };

/**
 * This machine's terminals, held by `here`, and those of the machines with a client, held there. `hostOf` says which
 * host a space is on, if there's such a space. A terminal in a space that isn't on its machine is ended, not shown:
 * the space was deleted or moved, or the machine is hacked and wants the user to type into it.
 */
export class TerminalsEverywhere implements TerminalBackend {
  constructor(
    private readonly here: TerminalBackend,
    private readonly machines: Machines,
    private readonly hostOf: (spaceId: string) => string | undefined,
  ) {
    // Spaces may have been deleted while it was away.
    machines.on("change", (name) => {
      if (machines.connected(name)) this.on(name).catch(() => undefined);
    });
  }

  async spawn(opts: SpawnOptions): Promise<Terminal> {
    const { machine, spaceId, name, cwd } = opts;
    if (!machine) return this.here.spawn(opts);
    await this.machines.wake(machine.name);
    const run = machine.addAccount
      ? { addAccount: machine.addAccount }
      : machine.login
        ? { login: machine.login }
        : { shell: cwd };
    const body = JSON.stringify({ spaceId, ...(name && { name }), run } satisfies MachineTerminalRequest);
    const started = await asHere(
      this.machines.ask(machine.name, "/terminals", MachineTerminal, { method: "POST", body, headers: JSON_BODY }),
    );
    return this.terminalOf(machine.name, { ...started, spaceId });
  }

  async list(spaceId?: string, { others: asked }: { others?: string[] } = {}): Promise<Terminal[]> {
    const all = this.machines
      .list()
      .flatMap((m) => (m.connected && m.terminals && (!asked || asked.includes(m.name)) ? [m.name] : []));
    const names = spaceId === undefined ? all : all.filter((name) => name === this.hostOf(spaceId));
    // One that's going away, say, has none to show.
    const there = names.map((name) => this.on(name).catch(() => []));
    const others = (await Promise.all(there)).flat();
    const here = await this.here.list(spaceId).catch((e) => {
      // What holds them here isn't running, which doesn't matter to the others.
      if (others.length || (spaceId !== undefined && names.length)) return [];
      throw e;
    });
    return [...here, ...others.filter((t) => spaceId === undefined || t.spaceId === spaceId)];
  }

  /** Whether the machine has a terminal, shown or not, whose shell would freeze with it. */
  async anyOn(machine: string): Promise<boolean> {
    if (!this.machines.list().some((m) => m.name === machine && m.terminals)) return false;
    // It's asked only to decide whether to let the machine go, which the asking mustn't hold up.
    return (await this.on(machine, true)).length > 0;
  }

  async get(id: string): Promise<Terminal | null> {
    const at = parts(id);
    if (!at) return this.here.get(id);
    if (!this.machines.has(at.machine)) return null;
    return (await this.on(at.machine)).find((t) => t.id === id) ?? null;
  }

  rename(id: string, name: string): Promise<boolean> {
    return parts(id) ? this.change(id, { name }) : this.here.rename(id, name);
  }

  async kill(id: string): Promise<boolean> {
    return parts(id) ? this.change(id) : this.here.kill(id);
  }

  attach(id: string, opts: AttachOptions): TerminalStream {
    const at = parts(id);
    if (!at) return this.here.attach(id, opts);
    let typed: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        typed = c;
      },
      // The request went, before that's heard from its answer.
      cancel: () => {
        typed = undefined;
      },
    });
    const gone = new AbortController();
    let closed = false;
    const end = (reason: string, ended: boolean) => {
      if (closed) return;
      closed = true;
      gone.abort();
      opts.onClose(reason, ended);
    };
    const read = async () => {
      if (!(await this.get(id))) return end("no such terminal", true);
      const path = `/terminals/${at.there}/io`;
      const res = await this.machines.fetch(at.machine, path, { method: "POST", body, signal: gone.signal });
      if (!res.ok || !res.body) return end("no such terminal", res.status === 404);
      for await (const chunk of res.body) {
        if (closed) return;
        opts.onData(chunk);
      }
      end("the terminal ended", true);
    };
    read().catch((e) => end(e instanceof Error ? e.message : String(e), false));
    // One at a time, so the last size asked for is the one it gets.
    let sizing: Promise<unknown> = Promise.resolve();
    return {
      write: (bytes) => {
        if (!closed) typed?.enqueue(new Uint8Array(bytes));
      },
      resize: (cols, rows) => {
        sizing = sizing.then(() => closed || this.change(id, { cols, rows })).catch(() => undefined);
      },
      close: () => {
        closed = true;
        gone.abort();
      },
    };
  }

  /** Changes one there, or ends it without a `change`; false if there's no such terminal. */
  private async change(id: string, change?: MachineTerminalChange): Promise<boolean> {
    const at = parts(id);
    if (!at || !(await this.get(id))) return false;
    const init = change ? { method: "PATCH", body: JSON.stringify(change), headers: JSON_BODY } : { method: "DELETE" };
    try {
      await this.machines.ask(at.machine, `/terminals/${at.there}`, Nothing, init);
      return true;
    } catch (e) {
      if (e instanceof AnswerError && e.status === 404) return false;
      throw e;
    }
  }

  private async on(machine: string, passive = false): Promise<Terminal[]> {
    try {
      const all = await this.machines.ask(machine, "/terminals", z.array(MachineTerminal).max(100), { passive }, LIST);
      const [shown, orphans] = [true, false].map((is) =>
        all.filter((t) => (this.hostOf(t.spaceId) === machine) === is),
      );
      for (const { id } of orphans ?? [])
        this.machines.ask(machine, `/terminals/${id}`, Nothing, { method: "DELETE" }).catch(() => undefined);
      return (shown ?? []).map((t) => this.terminalOf(machine, t));
    } catch (e) {
      // Turned off there since.
      if (e instanceof AnswerError) return [];
      throw e;
    }
  }

  private terminalOf(machine: string, { id, ...terminal }: MachineTerminal): Terminal {
    return { ...terminal, id: idOf(machine, id), foreground: "", remote: true };
  }
}

const JSON_BODY = { "content-type": "application/json" };
