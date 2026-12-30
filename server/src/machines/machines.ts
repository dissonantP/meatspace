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
import { runPower, type Sleep } from "./power";

/** Between tries, the first and the longest. */
const FIRST_WAIT_MS = 1000;
const LONGEST_WAIT_MS = 15_000;
/** How long a machine that's let go gets to end its agents. */
const LEAVE_MS = 5000;
/** How long someone who asks for a try now waits for how it went. */
const TRY_MS = 35_000;
/** How long nothing has to use a machine that may sleep before it's let go. */
const QUIET_MS = 60_000;
/** How long a machine that was let go has to answer before it counts as offline: it may have to boot. */
const WAKE_MS = 60_000;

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
  sharedCode: claim(said.sharedCode),
  claudeAccounts: claim(said.claudeAccounts),
  borrowsClaude: claim(said.borrowsClaude),
  holdsAgents: claim(said.holdsAgents),
  writes: claim(said.writes),
  showsOwn: claim(said.showsOwn),
  meatspace: claim(said.meatspace),
});

/** Says nothing: an older client than the last one there doesn't say all that one did, which doesn't hold for it. */
const NOT_SAID = Object.fromEntries(Object.keys(Claims.shape).map((name) => [name, undefined]));

/** What's kept of a machine: mostly what its client last said. */
const Machine = z.object({
  lastSeen: z.string().optional(),
  ...Claims.shape,
  codex: claim(CodexInfo),
  /** It was let go and hasn't been woken since: the next server leaves it so, as connecting would wake it. */
  asleep: z.boolean().optional(),
});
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
  /** Whether it may be let go while there's nothing to do, so that it can sleep, and the commands for that. */
  sleep: Sleep;
  /** Its sleep command, while that runs: waking it waits, or it would be put to sleep again. */
  sleeping?: Promise<void> | undefined;
  /** A wake has got as far as connecting. */
  dialing?: boolean;
  /** How its sleep or wake command failed, the last time it did. */
  failed: Partial<Record<"sleep" | "wake", string>>;
  /** Let go, and not up again yet. */
  resting?: boolean;
  /** The wake under way. */
  waking?: Promise<void> | undefined;
  /** When something last connected to it or woke it. */
  used: number;
  lettingGo?: boolean;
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
 *
 * One that may sleep is let go once there's nothing to do there (see `idle`), and connected to again only when `wake`
 * asks for that: connecting is what wakes it, and asking it something doesn't.
 */
export class Machines extends EventEmitter<{ change: [name: string]; tried: [name: string] }> {
  private readonly file: string;
  /** This Meatspace, always the same one: a client keeps to the first that connects. */
  private readonly id: string;
  private known: Record<string, Machine>;
  private readonly dialed = new Map<string, Dialed>();
  private readonly links = new Map<string, Link>();
  /**
   * Asked before a machine is let go: puts away what's idle there and gives a last look, to be taken at once, or
   * undefined while there's something to do. No machine is let go without it.
   */
  idle: ((name: string) => Promise<(() => boolean) | undefined>) | undefined;
  /** Resolves once a machine that has just woken has what it needs for work. */
  prepare: ((name: string) => Promise<unknown>) | undefined;
  private readonly looking: NodeJS.Timeout;
  private readonly quietMs: number;
  private readonly wakeMs: number;
  /** This run of the server, for a client to tell its agents from those an earlier run left behind. */
  readonly run = randomUUID();

  constructor(
    configDir: string,
    /** The release of the client this server comes with. */
    private readonly release = RELEASE,
    { quietMs = QUIET_MS, wakeMs = WAKE_MS } = {},
  ) {
    super();
    this.setMaxListeners(0);
    this.file = join(configDir, "machines.json");
    const kept = existsSync(this.file) ? MachinesFile.parse(JSON.parse(readFileSync(this.file, "utf8"))) : undefined;
    this.id = kept?.id ?? randomUUID();
    this.known = kept?.machines ?? {};
    this.quietMs = quietMs;
    this.wakeMs = wakeMs;
    this.looking = setInterval(
      () => {
        for (const [name, machine] of this.dialed)
          this.letGoIfIdle(name, machine).catch((e) => console.error(`machine ${name}:`, e));
      },
      Math.min(quietMs / 4, 10_000),
    );
    this.looking.unref();
  }

  /** Stays connected to the machine through `prefix` from now on; without one, lets it go and forgets it. */
  set(name: string, prefix?: CommandPrefix, power: Sleep = {}) {
    const before = this.dialed.get(name);
    let gone = false;
    if (before && prefix && isDeepStrictEqual(before.prefix, prefix)) {
      before.sleep = power;
      if (!power.sleepCommand) delete before.failed.sleep;
      if (!power.wakeCommand) delete before.failed.wake;
      if (!power.maySleep) this.wake(name)?.catch(() => undefined);
      return;
    }
    if (before) {
      this.dialed.delete(name);
      gone = this.leave(name, before);
    }
    if (prefix) {
      const machine: Dialed = {
        prefix,
        stop: new AbortController(),
        wake: () => undefined,
        sleep: power,
        failed: {},
        used: 0,
      };
      // Kept from the server before this one; reached another way, it's another matter.
      if (!before && power.maySleep && this.known[name]?.asleep) machine.resting = true;
      else if (this.known[name]?.asleep) this.update(name, { asleep: undefined });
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
      .map(([name, { error, needs, resting, failed }]) => {
        const { codex: _, asleep: __, release, ...machine } = this.known[name] ?? {};
        return {
          name,
          connected: this.links.has(name),
          ...(resting && { asleep: true }),
          ...((failed.sleep || failed.wake) && { commandFailed: { ...failed } }),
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

  /** Whether the machine takes hooks and workflows too, as its client says now. */
  sharesCode(name: string): boolean {
    return this.shares(name) && this.known[name]?.sharedCode === true;
  }

  /** Whether the machine takes the shared instructions, as its client says now. */
  shares(name: string): boolean {
    return this.links.has(name) && this.known[name]?.sharedInstructions === true;
  }

  /** Codex on the machine, as its client last said. */
  codex(name: string): CodexInfo | undefined {
    return this.known[name]?.codex;
  }

  /** The command that reaches it. */
  prefixOf(name: string): CommandPrefix | undefined {
    return this.dialed.get(name)?.prefix;
  }

  /** Keeps a machine that may sleep from being let go for a while. */
  keepAwake(name: string) {
    const machine = this.dialed.get(name);
    if (machine) machine.used = Date.now();
  }

  has(name: string): boolean {
    return this.dialed.has(name);
  }

  connected(name: string): boolean {
    return this.links.has(name);
  }

  /** Whether it was let go so that it can sleep, and isn't up again yet: that's not being offline. */
  asleep(name: string): boolean {
    return this.dialed.get(name)?.resting === true;
  }

  /**
   * Says there's something to do on the machine, which keeps it from being let go for a while. For one that was, has
   * it connect again: resolves once it's ready for work, and fails (DisconnectedError) if it doesn't answer. Gives
   * nothing for any other, which is left to be reached as ever.
   */
  wake(name: string): Promise<void> | undefined {
    const machine = this.dialed.get(name);
    if (!machine) return undefined;
    machine.used = Date.now();
    // One that's gone by itself, and that connecting doesn't wake, is woken the same way.
    const stopped = machine.sleep.maySleep && machine.sleep.wakeCommand && machine.error && !this.links.has(name);
    if (stopped) machine.resting = true;
    if (!machine.resting) return undefined;
    machine.waking ??= this.rouse(name, machine);
    return machine.waking;
  }

  private async rouse(name: string, machine: Dialed): Promise<void> {
    await machine.sleeping;
    const { wakeCommand } = machine.sleep;
    // Connecting is tried whatever it says.
    if (wakeCommand) await this.runFor(name, machine, "wake", wakeCommand);
    const signal = AbortSignal.any([AbortSignal.timeout(this.wakeMs), machine.stop.signal]);
    // The connection loop waits for this.
    machine.dialing = true;
    machine.wake();
    try {
      while (!this.links.has(name)) await once(this, "change", { signal });
      await this.prepare?.(name);
    } catch {
      // It didn't answer, which the look at its connection below says.
    }
    machine.resting = false;
    machine.dialing = false;
    machine.waking = undefined;
    machine.used = Date.now();
    if (this.dialed.get(name) === machine) this.update(name, { asleep: undefined });
    this.emit("change", name);
    if (!this.links.has(name)) throw new DisconnectedError(machine.error ?? `${name} didn't wake`);
  }

  /** Ends the connection of a machine that may sleep once nothing needs it. Its agents stay as they are. */
  private async letGoIfIdle(name: string, machine: Dialed) {
    const link = this.links.get(name);
    const { used } = machine;
    // Only agents that go on without a connection can be left.
    if (!link || !machine.sleep.maySleep || machine.resting || machine.lettingGo || !this.holdsAgents(name)) return;
    if (link.busy || Date.now() - used < this.quietMs) return;
    machine.lettingGo = true;
    try {
      const stillIdle = await this.idle?.(name);
      // From here to the end nothing is awaited, so nothing new slips in.
      if (!stillIdle?.() || machine.used !== used || link.busy) return;
      if (this.links.get(name) !== link || this.dialed.get(name) !== machine || !machine.sleep.maySleep) return;
      this.update(name, { asleep: true });
      machine.resting = true;
      this.links.delete(name);
      this.emit("change", name);
      await link.finish();
      const { sleepCommand } = machine.sleep;
      // Not if something needs it again by now.
      if (sleepCommand && !machine.waking) {
        machine.sleeping = this.runFor(name, machine, "sleep", sleepCommand).finally(() => {
          machine.sleeping = undefined;
        });
      }
    } finally {
      machine.lettingGo = false;
    }
  }

  private async runFor(name: string, machine: Dialed, which: "sleep" | "wake", command: readonly string[]) {
    const failed = await runPower(command, machine.stop.signal);
    if (failed === machine.failed[which]) return;
    if (failed) machine.failed[which] = failed;
    else delete machine.failed[which];
    this.emit("change", name);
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
    clearInterval(this.looking);
    const links = [...this.links.values()];
    const dialed = [...this.dialed.values()];
    this.dialed.clear();
    await Promise.all(links.map((link) => link.finish()));
    for (const { stop } of dialed) stop.abort();
  }

  /** Tries to connect now rather than when it's next due; resolves once that worked or didn't. */
  async tryNow(name: string): Promise<void> {
    const machine = this.dialed.get(name);
    if (!machine) return;
    const waking = this.wake(name);
    if (waking) return waking.catch(() => undefined);
    if (this.connected(name)) return;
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
      if (machine.resting && !machine.dialing) {
        await this.pause(machine);
        wait = FIRST_WAIT_MS;
        continue;
      }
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
      if (machine.resting) {
        // Let go just now, or a try to wake it that failed, which isn't said before it's given up on.
        if (machine.dialing && !connected) {
          Object.assign(machine, { error, needs });
          await this.pause(machine, FIRST_WAIT_MS);
        }
        continue;
      }
      const news = connected || machine.error !== error || machine.needs !== needs;
      Object.assign(machine, { error, needs });
      if (news) this.emit("change", name);
      this.emit("tried", name);
      if (connected && Date.now() - since > LONGEST_WAIT_MS) wait = FIRST_WAIT_MS;
      // Spread out, so many machines aren't all tried in the same moment.
      const woken = await this.pause(machine, wait * (0.5 + Math.random() / 2));
      wait = woken ? FIRST_WAIT_MS : Math.min(wait * 2, LONGEST_WAIT_MS);
    }
  }

  /** Waits for `ms`, or without end, until the machine is woken or let go for good; whether it was woken. */
  private async pause(machine: Dialed, ms?: number): Promise<boolean> {
    const woken = new AbortController();
    machine.wake = () => woken.abort();
    const signal = AbortSignal.any([machine.stop.signal, woken.signal]);
    if (ms !== undefined) await sleep(ms, undefined, { signal }).catch(() => undefined);
    else if (!signal.aborted) await once(signal, "abort");
    machine.wake = () => undefined;
    return woken.signal.aborted;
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
      Object.assign(machine, { error: undefined, needs: undefined, used: Date.now() });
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
