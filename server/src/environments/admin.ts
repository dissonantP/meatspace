import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type CreateSpaceRequest,
  type Environment,
  EnvironmentKind,
  type EnvironmentList,
  type EnvironmentLosses,
  HOME_SPACE_ID,
  HostId,
  type HostSettings,
  KindName,
  NAME_PLACEHOLDER,
  type NewEnvironmentRequest,
  type Space,
} from "@meatspace/shared";
import { z } from "zod";
import type { HostAdmin } from "../agents/host-admin";
import { ConflictError, NotFoundError } from "../agents/manager";
import { hostOf } from "../agents/off-machine";
import { writeJsonFile } from "../json-file";
import { shellThere } from "../machines/dial";
import { plain } from "../machines/link";
import { editSettings, loadSettings } from "../settings";
import { slug } from "../slug";
import type { SpaceStore } from "../spaces/store";
import { type ProcessStart, runCommand } from "../tasks/command";
import { installScript, LOOKED, LOSS, lossesScript } from "./scripts";

/** How long each step gets. */
const TIMES = { create: 15 * 60_000, install: 15 * 60_000, connect: 2 * 60_000, delete: 5 * 60_000, look: 60_000 };
/** How much of what a command said is shown. */
const SAID = 2000;

/** What a failure is called, by the phase it stopped. */
const FAILED = { create: "Create failed", setup: "Install failed", ready: "Failed", delete: "Delete failed" } as const;

/**
 * What Meatspace keeps of an environment it made: written before anything runs, so none is ever there without being
 * listed. `phase` is what's to be done, or with `error` what failed.
 */
const Record = z.object({
  name: HostId,
  kind: KindName,
  phase: z.enum(["create", "setup", "ready", "delete"]),
  /** As it was when create last ran: an edit of the kind doesn't change what removes one already made. */
  deleteCommand: z.array(z.string()).min(1),
  error: z.string().optional(),
  said: z.string().optional(),
});
type Record = z.infer<typeof Record>;

/** What runs for one now. */
type Work = { stop: AbortController; done: Promise<void>; step: Environment["state"]; said: string };

export type EnvironmentDeps = {
  configDir: string;
  dataDir: string;
  hosts: Pick<HostAdmin, "save" | "remove" | "removable">;
  machines: {
    tryNow(name: string): Promise<void>;
    whenConnected(name: string, signal: AbortSignal): Promise<void>;
    error(name: string): string | undefined;
    folders(name: string): readonly string[];
  };
  /** Has one that was let go connect again. */
  wake: (name: string) => Promise<void> | undefined;
  spaces: SpaceStore;
  createSpace: (req: CreateSpaceRequest) => Promise<Space>;
  /** The client's install script, which `npm run build` makes. */
  installer: string;
  /** Meatspace is on hold: nothing is run. */
  onHold?: boolean;
};

/** The words with the environment's name in them. Run without a shell, so nothing in a name could be run. */
const named = (words: readonly string[], name: string) =>
  words.map((w) => w.replaceAll(NAME_PLACEHOLDER, name)) as [string, ...string[]];

const said = (output: string) => output.slice(-SAID).split("\n").map(plain).join("\n").trim();

/**
 * Ephemeral environments: the user's kinds, in settings.json, and the machines made from them, recorded in
 * `<config>/data/environments.json`. Each is also an ordinary client host of the same name, so all that goes for a
 * machine goes for it. Meatspace knows no vendor: it runs the kind's commands.
 */
export class Environments {
  private readonly file: string;
  private records: Record[];
  private readonly work = new Map<string, Work>();
  private closed = false;

  constructor(private readonly deps: EnvironmentDeps) {
    this.file = join(deps.dataDir, "environments.json");
    this.records = existsSync(this.file) ? z.array(Record).parse(JSON.parse(readFileSync(this.file, "utf8"))) : [];
  }

  /** Whether Meatspace made a machine of this name. */
  has(name: string): boolean {
    return this.records.some((r) => r.name === name);
  }

  /** Whether it's still to be made, or failed at that: not there yet rather than offline. */
  making(name: string): boolean {
    return this.records.some((r) => r.name === name && (r.phase === "create" || r.phase === "setup"));
  }

  list(): EnvironmentList {
    const spaces = this.deps.spaces.list();
    return {
      kinds: Object.entries(this.kinds()).map(([name, kind]) => ({ name, ...kind })),
      environments: this.records.map((r) => ({
        name: r.name,
        kind: r.kind,
        ...this.standing(r),
        spaces: spaces.filter((s) => hostOf(s.settings) === r.name).map(({ id, name }) => ({ id, name })),
      })),
    };
  }

  private standing(r: Record): Pick<Environment, "state" | "said" | "error" | "deleteFailed"> {
    const running = this.work.get(r.name);
    if (running) return { state: running.step, said: said(running.said) };
    if (r.phase === "ready") return { state: "ready", said: "" };
    return {
      state: "failed",
      said: r.said ?? "",
      // One with nothing running and no error is left as it was on hold.
      error: r.error ?? "it isn't finished",
      ...(r.phase === "delete" && { deleteFailed: true }),
    };
  }

  /** What a restart would cut off for good: install and connect start again by themselves. */
  atWork(): string[] {
    return [...this.work].flatMap(([name, w]) => (w.step === "creating" || w.step === "deleting" ? [name] : []));
  }

  saveKind(name: string, kind: EnvironmentKind, { onlyNew = false } = {}) {
    if (onlyNew && Object.hasOwn(this.kinds(), name)) throw new ConflictError(`there's already a type ${name}`);
    this.editKinds((kinds) => ({ ...kinds, [KindName.parse(name)]: EnvironmentKind.parse(kind) }));
  }

  removeKind(name: string) {
    this.kind(name);
    if (this.records.some((r) => r.kind === name))
      throw new ConflictError(`there are environments of the type ${name}: delete them first`);
    this.editKinds(({ [name]: _, ...others }) => others);
  }

  /** Makes a space on a new environment of a kind, which is made in the background. */
  async create({ kind: kindName, space }: z.output<z.ZodType<NewEnvironmentRequest>>): Promise<Space> {
    const kind = this.kind(kindName);
    if (this.deps.onHold) throw new ConflictError("Meatspace is on hold");
    this.deps.spaces.checkName(space.parentId === undefined ? HOME_SPACE_ID : space.parentId, space.name.trim());
    const name = this.freeName(slug(kindName, "env").slice(0, 24));
    const record: Record = { name, kind: kindName, phase: "create", deleteCommand: named(kind.deleteCommand, name) };
    this.put(record);
    let made: Space;
    try {
      this.addHost(name, kind);
      const settings = { ...space.settings, host: name, folder: { kind: "auto" as const } };
      made = await this.deps.createSpace({ ...space, settings });
    } catch (e) {
      // Nothing has run yet, so there's nothing to keep.
      this.drop(name);
      throw e;
    }
    this.start(record, "creating", (work) => this.make(record, work));
    return made;
  }

  /** Tries again what failed, with the kind's commands as they are now. */
  retry(name: string) {
    const record = this.record(name);
    this.idle(name);
    if (record.phase === "ready") throw new ConflictError(`${name} is ready`);
    if (this.deps.onHold) throw new ConflictError("Meatspace is on hold");
    const kind = this.kind(record.kind);
    const now: Record = { ...record, error: undefined, said: undefined };
    if (record.phase === "delete") {
      this.deleting({ ...now, deleteCommand: named(kind.deleteCommand, name) });
      return;
    }
    this.addHost(name, kind);
    if (record.phase === "setup") {
      this.put(now);
      this.start(now, "installing", (work) => this.setUp(now, work));
      return;
    }
    // Create may have got part of the way, so what's there is removed first: with the command as it was, which knows
    // where that was made, and as it is now, which may have a mistake put right.
    this.put(now);
    const removals = [now.deleteCommand, named(kind.deleteCommand, name)];
    this.start(now, "creating", (work) => this.make(now, work, removals));
  }

  /**
   * Deletes the environment with the kind's delete command, then its host and record; with `forget`, after a failure,
   * the user says it's gone already and no command runs. Only for one that's recorded, with nothing on it.
   */
  async remove(name: string, { forget = false } = {}) {
    const { error } = this.record(name);
    if (forget && !error) throw new ConflictError(`${name} hasn't failed: delete it`);
    if (!forget && this.deps.onHold) throw new ConflictError("Meatspace is on hold");
    if (this.work.get(name)?.step === "deleting") throw new ConflictError(`${name} is being deleted`);
    this.deps.hosts.removable(name);
    const running = this.work.get(name);
    if (running) {
      // Before waiting, so that asking again meanwhile is refused.
      running.step = "deleting";
      running.stop.abort();
      await running.done;
      // Another may have asked meanwhile, or the server is stopping.
      if (this.work.has(name) || this.closed) throw new ConflictError(`${name} is being deleted`);
    }
    const record = this.record(name);
    if (forget) return this.gone(name);
    this.deleting({ ...record, error: undefined, said: undefined });
  }

  /** Git repos on it with work that's nowhere else, if it can be asked. */
  async losses(name: string): Promise<EnvironmentLosses> {
    const record = this.record(name);
    if (record.phase !== "ready") return { error: "it isn't ready" };
    if (this.deps.onHold) return { error: "Meatspace is on hold" };
    try {
      await this.deps.wake(name);
      const host = loadSettings(this.deps.configDir).hosts[name];
      if (!host?.prefix) return { error: "it can't be reached" };
      const run = await runCommand({
        command: shellThere(host.prefix),
        cwd: homedir(),
        input: lossesScript(this.deps.machines.folders(name)),
        timeoutMs: TIMES.look,
        signal: new AbortController().signal,
      });
      const lines = run.output.split("\n");
      if (!lines.includes(LOOKED)) return { error: said(run.output).slice(-500) || "it can't be reached" };
      return { repos: lines.flatMap((l) => (l.startsWith(LOSS) ? [plain(l.slice(LOSS.length))] : [])).slice(0, 50) };
    } catch (e) {
      return { error: plain((e as Error).message) };
    }
  }

  /** At start: takes up what a restart cut off, where that's safe, and says so where it isn't. */
  resume() {
    const hosts = loadSettings(this.deps.configDir).hosts;
    for (const record of this.records) {
      const kind = this.kinds()[record.kind];
      // Cut off between the record and its host, or removed by hand.
      if (!hosts[record.name] && kind) this.addHost(record.name, kind);
      if (record.error || record.phase === "ready") continue;
      if (record.phase === "setup" && !this.deps.onHold)
        this.start(record, "installing", (work) => this.setUp(record, work));
      else {
        const why = this.deps.onHold ? "Meatspace is on hold" : "Meatspace restarted: it may or may not exist";
        this.put({ ...record, error: `${FAILED[record.phase]}: ${why}` });
      }
    }
  }

  /** Stops what runs, leaving the records as they are for the next start. */
  async close() {
    this.closed = true;
    for (const { stop } of this.work.values()) stop.abort();
    await Promise.all([...this.work.values()].map((w) => w.done));
  }

  private deleting(record: Record) {
    const deleting: Record = { ...record, phase: "delete" };
    this.put(deleting);
    this.start(deleting, "deleting", async (work) => {
      await this.run(work, { command: deleting.deleteCommand as [string, ...string[]], timeoutMs: TIMES.delete });
      this.gone(deleting.name);
    });
  }

  private async make(record: Record, work: Work, removals: string[][] = []) {
    const kind = this.kind(record.kind);
    for (const command of new Map(removals.map((words) => [JSON.stringify(words), words])).values()) {
      // It fails where there's nothing to remove.
      await this.run(work, { command: command as [string, ...string[]], timeoutMs: TIMES.delete }).catch(() =>
        work.stop.signal.throwIfAborted(),
      );
      work.said = "";
    }
    const anew: Record = { ...record, deleteCommand: named(kind.deleteCommand, record.name) };
    this.put(anew);
    await this.run(work, { command: named(kind.createCommand, record.name), timeoutMs: TIMES.create });
    const made: Record = { ...anew, phase: "setup" };
    this.put(made);
    await this.setUp(made, work);
  }

  private async setUp(record: Record, work: Work) {
    const { name } = record;
    const kind = this.kind(record.kind);
    const host = loadSettings(this.deps.configDir).hosts[name];
    if (!host?.client) throw new Error("its host is gone");
    work.step = "installing";
    work.said = "";
    const claude = !host.ownClaudeAccount;
    const input = installScript(readFileSync(this.deps.installer, "utf8"), kind.folders, claude);
    await this.run(work, { command: shellThere(host.prefix), input, timeoutMs: TIMES.install });
    work.step = "connecting";
    const signal = AbortSignal.any([work.stop.signal, AbortSignal.timeout(TIMES.connect)]);
    void this.deps.machines.tryNow(name);
    await this.deps.machines.whenConnected(name, signal).catch(() => {
      work.stop.signal.throwIfAborted();
      throw new Error(`it didn't connect: ${this.deps.machines.error(name) ?? "no answer"}`);
    });
    this.put({ ...record, phase: "ready" });
  }

  /** Runs one command, keeping what it says; fails if it does. */
  private async run(work: Work, start: Pick<ProcessStart, "command" | "input" | "timeoutMs">) {
    const before = work.said;
    const run = await runCommand({
      ...start,
      cwd: homedir(),
      signal: work.stop.signal,
      onOutput: (output) => {
        work.said = before + output;
      },
    });
    work.stop.signal.throwIfAborted();
    if (run.timedOut) throw new Error("it took too long");
    if (run.code !== 0) throw new Error(`the command ended with ${run.code ?? run.signal}`);
  }

  private start(record: Record, step: Work["step"], task: (work: Work) => Promise<void>) {
    const work: Work = { stop: new AbortController(), done: Promise.resolve(), step, said: "" };
    this.work.set(record.name, work);
    // After the caller, so `done` is set before anything can ask for it.
    work.done = Promise.resolve()
      .then(() => task(work))
      .catch((e) => {
        if (this.closed) return;
        const now = this.records.find((r) => r.name === record.name);
        // Stopped to delete it, which has its own say.
        if (now && !work.stop.signal.aborted)
          this.put({ ...now, error: `${FAILED[now.phase]}: ${plain((e as Error).message)}`, said: said(work.said) });
      })
      .catch((e) => console.error(`environment ${record.name}:`, e))
      .finally(() => {
        if (this.work.get(record.name) === work) this.work.delete(record.name);
      });
  }

  private gone(name: string) {
    this.deps.hosts.removable(name);
    this.drop(name);
  }

  private drop(name: string) {
    if (loadSettings(this.deps.configDir).hosts[name]) this.deps.hosts.remove(name);
    this.save(this.records.filter((r) => r.name !== name));
  }

  private freeName(base: string): string {
    const name = `${base}-${randomBytes(3).toString("hex")}`;
    return this.has(name) || loadSettings(this.deps.configDir).hosts[name] ? this.freeName(base) : name;
  }

  private addHost(name: string, kind: EnvironmentKind) {
    // One that isn't there gets the kind's level and login; one that is keeps what the user has since set.
    const first = !loadSettings(this.deps.configDir).hosts[name] && {
      level: kind.level,
      ownClaudeAccount: !kind.claudeAccount,
    };
    const fill = (words?: string[]) => words && named(words, name);
    const settings: HostSettings = {
      client: true,
      prefix: named(kind.prefix, name),
      ...(kind.maySleep && { maySleep: true }),
      ...(kind.wakeCommand && { wakeCommand: fill(kind.wakeCommand) }),
      ...(kind.sleepCommand && { sleepCommand: fill(kind.sleepCommand) }),
    };
    this.deps.hosts.save(name, settings, first ? { with: first } : {});
  }

  private idle(name: string) {
    if (this.work.has(name)) throw new ConflictError(`${name} is being worked on`);
  }

  private record(name: string): Record {
    const record = this.records.find((r) => r.name === name);
    if (!record) throw new NotFoundError(`no environment ${name}`);
    return record;
  }

  private put(record: Record) {
    const at = this.records.findIndex((r) => r.name === record.name);
    this.save(at < 0 ? [...this.records, record] : this.records.with(at, record));
  }

  private save(records: Record[]) {
    writeJsonFile(this.file, records);
    this.records = records;
  }

  private kinds() {
    return loadSettings(this.deps.configDir).environmentKinds;
  }

  private kind(name: string): EnvironmentKind {
    const kinds = this.kinds();
    const kind = Object.hasOwn(kinds, name) ? kinds[name] : undefined;
    if (!kind) throw new NotFoundError(`no type of environment ${name}`);
    return kind;
  }

  private editKinds(edit: (kinds: { [name: string]: unknown }) => { [name: string]: unknown }) {
    editSettings(this.deps.configDir, (raw) => {
      raw.environmentKinds = edit((raw.environmentKinds ?? {}) as { [name: string]: unknown });
    });
  }
}
