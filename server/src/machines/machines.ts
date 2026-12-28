import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { ClientStatus, CodexInfo, HostId, type LoosestMode, type MachineInfo } from "@meatspace/shared";
import { z } from "zod";
import type { CommandPrefix } from "../agents/host-exec";
import { RELEASE } from "../client/release";
import { writeJsonFile } from "../json-file";
import { AGENTS } from "./agents-api";
import { dial, NotInstalledError } from "./dial";
import { PROTOCOL, sayHost } from "./hello";
import { AnswerError, type AnswerLimits, DisconnectedError, Link, type LinkRequest } from "./link";

/** Between tries, the first and the longest. */
const FIRST_WAIT_MS = 1000;
const LONGEST_WAIT_MS = 15_000;
/** How long a machine that's let go gets to end its agents. */
const LEAVE_MS = 5000;
/** How long someone who asks for a try now waits for how it went. */
const TRY_MS = 35_000;

/** What a client says, read a field at a time: one it says in another way, being older or newer, is only not known. */
const claim = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);
const said = ClientStatus.shape;
const Claims = z.object({
  platform: claim(said.platform),
  release: claim(said.release),
  folders: claim(said.folders),
  terminals: claim(said.terminals),
  loosestMode: claim(said.loosestMode),
  sharedInstructions: claim(said.sharedInstructions),
  claudeAccounts: claim(said.claudeAccounts),
  borrowsClaude: claim(said.borrowsClaude),
  holdsAgents: claim(said.holdsAgents),
  writes: claim(said.writes),
});

/** Says nothing: an older client than the last one there doesn't say all that one did, which doesn't hold for it. */
const NOT_SAID = Object.fromEntries(Object.keys(Claims.shape).map((name) => [name, undefined]));

/** What's kept of a machine: what its client last said. */
const Machine = z.object({ lastSeen: z.string().optional(), ...Claims.shape, codex: claim(CodexInfo) });
type Machine = z.infer<typeof Machine>;
const MachinesFile = z.object({ id: z.string(), machines: z.record(HostId, Machine) });

/** One the server should stay connected to. */
type Dialed = {
  prefix: CommandPrefix;
  stop: AbortController;
  /** Tries again now, if it's waiting to. */
  wake: () => void;
  /** Why it isn't connected, once that was tried. */
  error?: string | undefined;
  needs?: MachineInfo["needs"];
};

/** There's no connection until that's done on the machine. */
class NeedsError extends Error {
  constructor(
    readonly needs: MachineInfo["needs"],
    message: string,
  ) {
    super(message);
  }
}

/**
 * The other machines that run the Meatspace client, by name. Which there are is the settings' to say (see `set`); the
 * server connects to each through its host's command prefix, and again whenever that ends. What a client said last is
 * kept in `<config>/machines.json`, and is only ever about its own machine. Emits `change` with a machine's name when it
 * connects, goes, or can't be reached for another reason than before.
 */
export class Machines extends EventEmitter<{ change: [name: string]; tried: [name: string] }> {
  private readonly file: string;
  /** This Meatspace, always the same one: a client keeps to the first that connects. */
  private readonly id: string;
  private known: Record<string, Machine>;
  private readonly dialed = new Map<string, Dialed>();
  private readonly links = new Map<string, Link>();
  /** This run of the server, for a client to tell its agents from those an earlier run left behind. */
  readonly run = randomUUID();

  constructor(
    configDir: string,
    /** The release of the client this server comes with. */
    private readonly release = RELEASE,
  ) {
    super();
    this.setMaxListeners(0);
    this.file = join(configDir, "machines.json");
    const kept = existsSync(this.file) ? MachinesFile.parse(JSON.parse(readFileSync(this.file, "utf8"))) : undefined;
    this.id = kept?.id ?? randomUUID();
    this.known = kept?.machines ?? {};
  }

  /** Stays connected to the machine through `prefix` from now on; without one, lets it go and forgets it. */
  set(name: string, prefix?: CommandPrefix) {
    const before = this.dialed.get(name);
    let gone = false;
    if (before && prefix && isDeepStrictEqual(before.prefix, prefix)) return;
    if (before) {
      this.dialed.delete(name);
      gone = this.leave(name, before);
    }
    if (prefix) {
      const machine: Dialed = { prefix, stop: new AbortController(), wake: () => undefined };
      this.dialed.set(name, machine);
      void this.stay(name, machine);
      if (gone) this.emit("change", name);
    } else if (Object.hasOwn(this.known, name)) {
      const { [name]: _, ...others } = this.known;
      this.save(others);
    }
    if (!prefix && gone) this.emit("change", name);
  }

  list(): MachineInfo[] {
    return [...this.dialed]
      .map(([name, { error, needs }]) => {
        const { codex: _, release, ...machine } = this.known[name] ?? {};
        return {
          name,
          connected: this.links.has(name),
          ...(error && { error }),
          ...(needs && { needs }),
          ...(release !== undefined && release !== this.release && { updateAvailable: true }),
          ...machine,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The folders the machine allows, as its client last said. */
  folders(name: string): readonly string[] {
    return this.known[name]?.folders ?? [];
  }

  /** The release of the machine's client, as it last said. */
  releaseOf(name: string): number | undefined {
    return this.known[name]?.release;
  }

  /** The loosest permission mode the machine allows, as its client last said. */
  loosestMode(name: string): LoosestMode {
    return this.known[name]?.loosestMode ?? "bypassPermissions";
  }

  /** Whether the agents there go on without this server, as its client last said. */
  holdsAgents(name: string): boolean {
    return this.known[name]?.holdsAgents === true;
  }

  /** Whether its client can do background work, as it last said. */
  writes(name: string): boolean {
    return this.known[name]?.writes === true;
  }

  /** Whether the machine takes the shared instructions, as its client says now. */
  shares(name: string): boolean {
    return this.links.has(name) && this.known[name]?.sharedInstructions === true;
  }

  /** Codex on the machine, as its client last said. */
  codex(name: string): CodexInfo | undefined {
    return this.known[name]?.codex;
  }

  has(name: string): boolean {
    return this.dialed.has(name);
  }

  connected(name: string): boolean {
    return this.links.has(name);
  }

  /** Why the machine isn't connected, if that's known. */
  error(name: string): string | undefined {
    return this.dialed.get(name)?.error;
  }

  /** Ends the machine's connection, if there is one; it's made again. For tests. */
  disconnect(name: string) {
    if (this.cutOff(name)) this.emit("change", name);
  }

  /**
   * Ends the machine's connection for good, and first the agents there: nothing here would know them any more, while the
   * host's next way takes up their sessions. And its Sites, which another way may not have, or gets told of anew. It goes
   * back to its own Claude login too. While it isn't connected, they stay until its client is asked for another.
   */
  private leave(name: string, { stop }: Dialed): boolean {
    const link = this.links.get(name);
    this.links.delete(name);
    if (!link) stop.abort();
    else {
      const init = { method: "DELETE", signal: AbortSignal.timeout(LEAVE_MS) };
      void Promise.allSettled([AGENTS, "/sites", "/claude-login"].map((all) => link.fetch(all, init)))
        .then(() => link.finish())
        .finally(() => stop.abort());
    }
    return link !== undefined;
  }

  private cutOff(name: string): boolean {
    const link = this.links.get(name);
    this.links.delete(name);
    link?.close();
    return link !== undefined;
  }

  /** Ends every connection for good, once what was asked on it is sent. */
  async close() {
    const links = [...this.links.values()];
    const dialed = [...this.dialed.values()];
    this.dialed.clear();
    await Promise.all(links.map((link) => link.finish()));
    for (const { stop } of dialed) stop.abort();
  }

  /** Tries to connect now rather than when it's next due; resolves once that worked or didn't. */
  async tryNow(name: string): Promise<void> {
    const machine = this.dialed.get(name);
    if (!machine || this.connected(name)) return;
    const signal = AbortSignal.timeout(TRY_MS);
    machine.wake();
    try {
      for (;;) if ((await once(this, "tried", { signal }))[0] === name) return;
    } catch {
      // It takes longer than anyone waits.
    }
  }

  /** Asks the machine's client (see Link.fetch); DisconnectedError while it isn't connected. */
  fetch(name: string, path: string, init?: LinkRequest): Promise<Response> {
    const link = this.links.get(name);
    if (!link) return Promise.reject(new DisconnectedError(`${name}'s client isn't connected`));
    return link.fetch(path, init);
  }

  /** Asks the machine's client for a JSON answer (see Link.ask). */
  ask<T>(name: string, path: string, schema: z.ZodType<T>, init?: LinkRequest, limits?: AnswerLimits): Promise<T> {
    const link = this.links.get(name);
    if (!link) return Promise.reject(new DisconnectedError(`${name}'s client isn't connected`));
    return link.ask(path, schema, init, limits);
  }

  /** Resolves once the machine is connected; fails if `signal` aborts first. */
  async whenConnected(name: string, signal: AbortSignal): Promise<void> {
    while (!this.connected(name)) {
      signal.throwIfAborted();
      await once(this, "change", { signal });
    }
  }

  /** Connects, and connects again a little later each time, up to a quarter of a minute, until it's stopped. */
  private async stay(name: string, machine: Dialed) {
    const { signal } = machine.stop;
    let wait = FIRST_WAIT_MS;
    while (!signal.aborted) {
      const since = Date.now();
      let connected = false;
      let error = "the connection ended";
      let needs: MachineInfo["needs"];
      try {
        await this.connect(name, machine, () => {
          connected = true;
        });
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        if (e instanceof NeedsError) needs = e.needs;
        else if (e instanceof NotInstalledError) needs = "install";
      }
      if (signal.aborted || this.dialed.get(name) !== machine) return;
      const news = connected || machine.error !== error || machine.needs !== needs;
      Object.assign(machine, { error, needs });
      if (news) this.emit("change", name);
      this.emit("tried", name);
      if (connected && Date.now() - since > LONGEST_WAIT_MS) wait = FIRST_WAIT_MS;
      const woken = new AbortController();
      machine.wake = () => woken.abort();
      // Spread out, so many machines aren't all tried in the same moment.
      const pause = AbortSignal.any([signal, woken.signal]);
      await sleep(wait * (0.5 + Math.random() / 2), undefined, { signal: pause }).catch(() => undefined);
      machine.wake = () => undefined;
      wait = woken.signal.aborted ? FIRST_WAIT_MS : Math.min(wait * 2, LONGEST_WAIT_MS);
    }
  }

  /** One connection, until it ends. */
  private async connect(name: string, machine: Dialed, onUsed: () => void) {
    const { signal } = machine.stop;
    const { hello, wire } = await dial(machine.prefix, signal);
    let link: Link | undefined;
    try {
      if (hello.for !== undefined && hello.for !== this.id)
        throw new NeedsError("forget", "its client belongs to another Meatspace");
      if (hello.protocol !== PROTOCOL)
        throw new NeedsError("update", "its client is from another version of Meatspace");
      // Kept before a client relies on it.
      if (!existsSync(this.file)) this.save(this.known);
      sayHost(wire.output, { id: this.id });
      link = await Link.over(wire);
      const status = await link.ask("/status", Claims);
      signal.throwIfAborted();
      this.links.set(name, link);
      Object.assign(machine, { error: undefined, needs: undefined });
      this.update(name, { ...NOT_SAID, ...status, lastSeen: new Date().toISOString() });
      onUsed();
      this.emit("change", name);
      this.emit("tried", name);
      await this.askCodex(name, link);
      await link.closed;
    } finally {
      link?.close();
      wire.end();
      if (link && this.links.get(name) === link) this.links.delete(name);
      if (link && this.dialed.get(name) === machine) this.update(name, { lastSeen: new Date().toISOString() });
    }
  }

  /** Asks for the machine's Codex. What's known of it stays if the connection goes first; a client that has none says so. */
  private async askCodex(name: string, link: Link) {
    let codex: CodexInfo | undefined;
    try {
      codex = await link.ask("/codex", CodexInfo);
    } catch (e) {
      if (!(e instanceof AnswerError)) return;
    }
    if (this.links.get(name) !== link || isDeepStrictEqual(codex, this.known[name]?.codex)) return;
    this.update(name, { codex });
    this.emit("change", name);
  }

  private update(name: string, change: { [K in keyof Machine]?: Machine[K] | undefined }) {
    this.save({ ...this.known, [name]: Machine.parse({ ...this.known[name], ...change }) });
  }

  /** Written first, so what's in use is never something that couldn't be kept. */
  private save(known: Record<string, Machine>) {
    writeJsonFile(this.file, { id: this.id, machines: known });
    this.known = known;
  }
}
