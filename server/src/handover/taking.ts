import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  type HandoverPreflight,
  type HandoverTake,
  HandoverTaking,
  HOME_SPACE_ID,
  LINK_PATH,
  MachineLevel,
  type SendMode,
  type Space,
} from "@meatspace/shared";
import { z } from "zod";
import { SESSION_ID } from "../activity/log";
import { keepsMode } from "../agents/cli/loosest";
import type { SessionRecord } from "../agents/registry";
import { transcriptPath } from "../agents/transcripts";
import { readKept } from "../client/site-messages";
import { writeJsonFile } from "../json-file";
import { LinkedError, type Links } from "../linked/links";
import { readAnswer } from "../machines/link";
import type { MovedTask } from "../tasks/tasks";
import { BUNDLE_VERSION, Bundle, type HandoverAsk, MOST_BUNDLE, Offered, Stands, timeZone } from "./bundle";
import { LibraryPart, Names, namedBy, type Placing, renamedIn, rolesOf, runsCommands } from "./library";
import { type Arrival, arrivingOrigin, type Handed } from "./state";
import { ofSpaces, type Stores, statesOf } from "./stores";

const Job = HandoverTaking.omit({ state: true }).extend({
  grant: z.string(),
  under: z.string(),
  /** A level, in a job kept from before taking them stopped choosing one. */
  show: z.union([z.boolean(), MachineLevel]).optional(),
  seen: z.string(),
  /** `staged`: the bundle is kept here, nothing of it taken in. `committed`: the other side has given them up. */
  phase: z.enum(["staged", "committed", "taken", "done"]),
  /** The folders that were gone already, as the check said. */
  gone: z.array(z.string()).optional(),
  /** The log's position before anything was taken in. */
  mark: z.number().optional(),
  /** Where the workflows and roles go, settled before the first is written. */
  names: Names.optional(),
  /** The other side was asked to commit, so it may have. */
  asked: z.boolean().optional(),
  doneAt: z.number().optional(),
});
type Job = z.infer<typeof Job>;

export type TakingOptions = {
  dataDir: string;
  links: Links;
  stores: Stores;
  /** Calls the other end of a link with a key of its own, while it's connected. */
  fetch: (
    link: string,
  ) =>
    | ((path: string, init: { method: string; body: string; headers: Record<string, string> }) => Promise<Response>)
    | undefined;
  /** A folder's real place, if agents on this machine may work there; throws otherwise. */
  resolveFolder: (path: string) => string;
  /** Claude's `projects` folder here, where the transcripts are. */
  projectsDir: string;
  /** The loosest mode an arriving agent may be in. */
  loosestMode: () => string;
  /** Which spaces may send notifications by this side's own setting. */
  sendMode: () => SendMode;
  /** Whether there's a role of this id here. */
  hasRole: (id: string) => boolean;
  /** What the client on this machine kept: where files attached there are, and what its Sites' pages stored. */
  client: { attachments: string; siteStorage: string };
  /** Something was taken in: what waits in its inboxes can be delivered. */
  arrived?: () => void;
  onHold?: boolean;
};

/**
 * The side that takes spaces over. It keeps the whole bundle on disk and checks it before it asks the other side to
 * commit, and takes nothing in until the other side has: so nothing runs on both. After a cut or a restart it asks how
 * the hand-over stands and goes on from there; it never decides by itself that they're its own.
 */
export class HandoverTaker {
  private readonly jobFile: string;
  private readonly bundleFile: string;
  private job: Job | undefined;
  private running: Promise<void> | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: TakingOptions) {
    this.jobFile = join(opts.dataDir, "handover-taking.json");
    this.bundleFile = join(opts.dataDir, "handover-bundle.json");
    this.job = existsSync(this.jobFile) ? Job.parse(JSON.parse(readFileSync(this.jobFile, "utf8"))) : undefined;
    // Once the other side may have given them up, only this link brings them in, or tells it they're here.
    opts.links.keepWhile((link) => {
      const job = this.job;
      if (!job || job.link !== link || job.phase === "done" || (job.phase === "staged" && !job.asked)) return undefined;
      return "A hand-over over this link isn't finished: the link stays until it is";
    });
  }

  start(everyMs = 10_000) {
    if (this.opts.onHold) return;
    this.timer = setInterval(() => void this.resume(), everyMs);
    this.timer.unref();
    void this.resume();
  }

  stop() {
    clearInterval(this.timer);
  }

  status(): HandoverTaking | undefined {
    const job = this.job;
    // One that's through isn't news for ever.
    if (!job || (job.doneAt !== undefined && Date.now() - job.doneAt > SAID_MS)) return undefined;
    const { link, spaces, error, notes } = job;
    const state = job.phase === "done" ? "done" : "waiting";
    const givable = job.phase === "staged";
    return { link, spaces, state, ...(givable && { givable }), ...(error && { error }), ...(notes && { notes }) };
  }

  /**
   * The user's way out of one that doesn't get through, as when the other side is gone for good. Nothing of it is taken
   * in here, now or later, so nothing runs on both; what was fetched stays in a file, as the other side may have handed
   * the spaces over without this one hearing. One it's known to have handed over isn't given up: it comes in.
   */
  async giveUpNow(): Promise<void> {
    if (this.opts.onHold) throw new LinkedError("Meatspace is on hold", 409);
    // More than once: another step may have started as the last one ended.
    while (this.running) await this.running;
    const job = this.job;
    if (!job || job.phase === "done") return;
    if (job.phase !== "staged") throw new LinkedError("They're handed over already: it finishes by itself", 409);
    this.running = this.letGo(job);
    try {
      await this.running;
    } finally {
      this.running = undefined;
    }
  }

  private async letGo(job: Job) {
    const ask = async (verb: "state" | "abort") =>
      this.opts.links.get(job.link)
        ? await this.ask(job.link, { verb, id: job.grant }).catch(() => undefined)
        : undefined;
    const stands = Stands.safeParse(await ask("state"));
    const state = stands.success ? stands.data.state : undefined;
    if (state === "committed" || state === "done")
      throw new LinkedError("The other side has handed them over: it finishes by itself", 409);
    if (state === "frozen") await ask("abort");
    this.discard();
  }

  /** The grant offered over the link, if any: a small answer, unlike what's offered. */
  async offered(link: string): Promise<{ grant?: string }> {
    // One that can't be asked, or doesn't know of this yet, offers nothing.
    const offered = await this.ask(link, { verb: "offer" }).catch(() => ({}));
    const { grant } = Offered.parse(offered);
    return grant ? { grant } : {};
  }

  async preflight(link: string): Promise<HandoverPreflight> {
    const { grant } = await this.offered(link);
    if (!grant) return {};
    const bundle = await this.fetchBundle(link, { verb: "check", id: grant });
    const { blockers, notes, runs, spaces, seen } = this.check(bundle, link);
    return { offer: { grant, spaces, blockers, notes, runs, seen } };
  }

  async take({ link, grant, under, show, seen }: HandoverTake): Promise<HandoverTaking | undefined> {
    if (this.opts.onHold) throw new LinkedError("Meatspace is on hold", 409);
    if (this.running || (this.job && this.job.phase !== "done"))
      throw new LinkedError("Another hand-over isn't finished", 409);
    this.opts.stores.spaces.get(under);
    const pulled = this.fetchBundle(link, { verb: "pull", id: grant }).then(async (bundle) => {
      writeJsonFile(this.bundleFile, bundle);
      const { blockers, spaces, gone } = await this.allowed(bundle, under, seen, link, grant);
      if (blockers.length) throw new LinkedError(blockers.join("; "), 409);
      const named = spaces.map(({ id, name }) => ({ id, name }));
      this.keep({ link, grant, under, seen, ...(show && { show }), spaces: named, gone, phase: "staged" });
    });
    this.running = pulled.catch(() => undefined);
    try {
      await pulled;
    } finally {
      this.running = undefined;
    }
    await this.resume();
    return this.status();
  }

  /** Goes on with a hand-over that isn't finished, one at a time. */
  resume(): Promise<void> {
    if (this.opts.onHold || !this.job || this.job.phase === "done") return this.running ?? Promise.resolve();
    this.running ??= this.advance()
      .catch((e) => {
        if (this.job) this.keep({ ...this.job, error: (e as Error).message });
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private async advance() {
    let job = this.job as Job;
    if (job.phase === "staged") {
      // With the link gone there's nobody to ask: what was fetched is set aside, never deleted.
      if (!this.opts.links.get(job.link)) return this.discard(true);
      const { state } = Stands.parse(await this.ask(job.link, { verb: "state", id: job.grant }));
      // Given up there, or never frozen: it's still the other side's.
      if (state === "gone" || state === "offered") return this.discard();
      if (state === "frozen") {
        const { blockers } = await this.allowed(this.staged(), job.under, job.seen, job.link, job.grant);
        if (blockers.length) throw new LinkedError(blockers.join("; "), 409);
        job = this.keep({ ...job, asked: true });
        Stands.parse(await this.ask(job.link, { verb: "commit", id: job.grant }));
      }
      job = this.keep({ ...job, phase: "committed", error: undefined, mark: this.opts.stores.activity.last() });
    }
    if (job.phase === "committed") {
      const notes = this.takeIn(job);
      job = this.keep({ ...job, phase: "taken", error: undefined, ...(notes.length && { notes }) });
      this.opts.arrived?.();
    }
    // With the link gone there's nobody to tell.
    if (this.opts.links.get(job.link)) await this.ask(job.link, { verb: "done", id: job.grant });
    this.keep({ ...job, phase: "done", error: undefined, doneAt: Date.now() });
    rmSync(this.bundleFile, { force: true });
  }

  /**
   * Forgets the job. Once the other side was asked to commit, it may have: what was fetched may be the only copy of
   * what it dropped, so it's set aside, never deleted (as when another Meatspace turns up on the link).
   */
  private discard(aside = !!this.job?.asked) {
    const grant = this.job?.grant;
    this.job = undefined;
    rmSync(this.jobFile, { force: true });
    if (aside && existsSync(this.bundleFile)) renameSync(this.bundleFile, `${this.bundleFile}.${grant}`);
    else rmSync(this.bundleFile, { force: true });
  }

  /** `check`, and against what the user saw; with a blocker it's given up, and nothing of it stays here. */
  private async allowed(bundle: Bundle, under: string, seen: string, link: string, grant: string) {
    const checked = this.check(bundle, link, under);
    const { blockers } = checked;
    if (checked.seen !== seen) blockers.unshift("What's offered changed since you looked: check it again");
    if (blockers.length) await this.giveUp(link, grant);
    return checked;
  }

  private async giveUp(link: string, grant: string) {
    try {
      await this.ask(link, { verb: "abort", id: grant });
    } finally {
      // It isn't committed, so it's theirs whether or not they heard.
      this.discard();
    }
  }

  private staged(): Bundle {
    return Bundle.parse(JSON.parse(readFileSync(this.bundleFile, "utf8")));
  }

  /**
   * Every store takes its part, in one go: nothing runs in between. Taking it again changes nothing. The other side has
   * given them up by now, so nothing that changed here meanwhile stops it: what comes out differently is returned.
   */
  private takeIn(job: Job): string[] {
    const { stores, links } = this.opts;
    const bundle = this.staged();
    const got = read(bundle);
    const { parts, handed, spaces } = got;
    const notes: string[] = [];
    const under = stores.spaces.has(job.under) ? job.under : HOME_SPACE_ID;
    if (under !== job.under) notes.push("The place picked for them is gone: they're under Home");
    const lost = new Set(this.lost(got).map((r) => r.id));
    const names = this.takeLibrary(job, parts.library);
    const arrival = this.arrival(handed, job, bundle.machine, under, lost, names, (path) =>
      notes.push(`The folder ${path} isn't there`),
    );
    for (const [name, state] of statesOf(stores))
      if (parts[name] !== undefined) state.import(state.schema.parse(parts[name]), arrival);
    for (const { id, name } of spaces) {
      const now = stores.spaces.has(id) ? stores.spaces.get(id).name : name;
      if (now !== name) notes.push(`${name} is named ${now} here: the name was taken`);
    }
    // What happened there before isn't news here.
    stores.subscriptions.passOver(job.mark ?? 0, stores.activity.last());
    for (const id of handed.spaces) {
      try {
        this.bring(id, job.link);
      } catch (e) {
        console.error(`a handed space's files from the client (${id}):`, e);
        notes.push("Some attached files or Site page data couldn't be copied");
      }
    }
    if (job.show && links.get(job.link)) links.show(job.link, [...handed.spaces]);
    return [...new Set(notes)];
  }

  private placing(from: string): Placing {
    const cap = this.opts.loosestMode();
    return {
      from,
      mode: (mode) => (keepsMode(cap, mode) ? mode : cap),
      named: namedBy(this.opts.stores.tasks.list()),
    };
  }

  /**
   * Writes the workflows and roles that are new here, under names settled and kept first, so a cut-off take goes on with
   * the same ones. A hand-over from before they were carried has none.
   */
  private takeLibrary(job: Job, raw: unknown): Names | undefined {
    if (raw === undefined) return undefined;
    const { library } = this.opts.stores;
    const part = LibraryPart.parse(raw);
    const placing = this.placing(job.link);
    const names = job.names ?? library.names(part, placing);
    if (!job.names) this.keep({ ...job, names });
    library.take(part, names, placing);
    return names;
  }

  /** What the client here kept of a space, copied: the originals stay, as chats name them. */
  private bring(space: string, link: string) {
    const { client, dataDir } = this.opts;
    const attached = join(client.attachments, space);
    if (existsSync(attached) && lstatSync(attached).isDirectory())
      cpSync(attached, join(dataDir, "attachments", space), {
        recursive: true,
        force: false,
        filter: (from) => !lstatSync(from).isSymbolicLink(),
      });
    const stored = join(client.siteStorage, `${space}.json`);
    if (!existsSync(stored) || !lstatSync(stored).isFile()) return;
    // For its Site shown over the link, and for it opened here (see siteData).
    for (const folder of [join(dataDir, "link-site-storage", link), join(dataDir, SEEDS)]) {
      const kept = join(folder, `${space}.json`);
      if (existsSync(kept)) continue;
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      copyFileSync(stored, kept);
    }
  }

  /**
   * The script for a page of a handed-over space's Site opened here: fills this browser's localStorage, once, with what
   * the Site's pages had stored there. A key that's set already stays as it is. Undefined for every other space.
   */
  siteData(space: string): string | undefined {
    const file = join(this.opts.dataDir, SEEDS, `${space}.json`);
    const items = existsSync(file) ? readKept(file, Items, console.error) : undefined;
    return items?.length ? `(${SEED_SCRIPT})(${JSON.stringify(space)}, ${JSON.stringify(items)});\n` : undefined;
  }

  private arrival(
    handed: Handed,
    { link, gone = [] }: Job,
    machine: string | undefined,
    under: string,
    lost: ReadonlySet<string>,
    names: Names | undefined,
    missing: (path: string) => void,
  ): Arrival {
    const cap = this.opts.loosestMode();
    return {
      ...handed,
      lost,
      gone: (path) => {
        if (existsSync(path)) return false;
        if (!gone.includes(path)) missing(path);
        return true;
      },
      under,
      from: link,
      origin: arrivingOrigin(handed.spaces, link, machine),
      workflow: (id) => (names ? names.flows[id]?.id : id),
      role: (id) => names?.roles[id]?.id ?? id,
      words: (text) => (names ? renamedIn(names, text) : text),
      mode: (mode) => (mode && keepsMode(cap, mode) ? mode : cap),
      // Checked before the commit. One gone since is kept as named: an agent's start refuses it (see the manager).
      folder: (path) => {
        try {
          return this.opts.resolveFolder(path);
        } catch {
          if (!gone.includes(path)) missing(path);
          return path;
        }
      },
    };
  }

  /** What would stop it, and what the user is to know before they confirm. */
  private check(bundle: Bundle, link: string, under: string = HOME_SPACE_ID) {
    const { stores, links } = this.opts;
    const unread = (blocker = "Update both Meatspaces first") => ({
      blockers: [blocker],
      notes: [] as string[],
      runs: [] as Run[],
      spaces: bundle.spaces,
      seen: "",
      gone: [] as string[],
    });
    if (bundle.version < BUNDLE_VERSION)
      return unread(`Update ${links.get(link)?.name ?? "the other Meatspace"} first: it's an older version`);
    if (bundle.version > BUNDLE_VERSION) return unread("Update this Meatspace first: it's the older version");
    let got: ReturnType<typeof read>;
    let library: Placed;
    try {
      got = read(bundle);
      for (const [name, state] of statesOf(stores))
        if (got.parts[name] !== undefined) state.schema.parse(got.parts[name]);
      library = this.place(got.parts.library, link);
    } catch (e) {
      console.error("a hand-over's bundle:", e);
      return unread();
    }
    const { handed, spaces, sessions, tasks } = got;
    const name = (id?: string) => spaces.find((s) => s.id === id)?.name ?? "?";
    const blockers = [...bundle.blockers];
    // One that's gone stops nothing: the check says what arrives without it.
    const folder = (path: string, of: string) => {
      if (!existsSync(path)) return;
      try {
        this.opts.resolveFolder(path);
      } catch (e) {
        blockers.push(`${of}: ${(e as Error).message}`);
      }
    };
    if (handed.spaces.has(under)) blockers.push("They can't go under one of themselves");
    if (
      spaces.some((s) => stores.spaces.has(s.id)) ||
      sessions.some((r) => stores.sessions.get(r.id)) ||
      [...handed.logs].some((id) => stores.activity.has(id)) ||
      tasks.some((t) => stores.tasks.list().some((kept) => kept.id === t.id))
    )
      blockers.push("Some of these spaces, chats or schedules are already here");
    // What the import would refuse, which after the commit would be too late.
    const parentOf = new Map(spaces.map((s) => [s.id, s.parentId]));
    const loops = spaces.some(({ id }) => {
      const above = new Set<string>();
      for (let up: string | null | undefined = id; up && parentOf.has(up); up = parentOf.get(up)) {
        if (above.has(up)) return true;
        above.add(up);
      }
      return false;
    });
    if (loops || [...handed.logs, ...handed.sessions].some((id) => !SESSION_ID.test(id)))
      blockers.push("Update both Meatspaces first");
    const taken = new Set(stores.spaces.list().flatMap((s) => (s.parentId === under ? [s.name] : [])));
    if (under === HOME_SPACE_ID) taken.add("Home");
    for (const top of spaces.filter((s) => !s.parentId || !handed.spaces.has(s.parentId))) {
      if (taken.has(top.name)) blockers.push(`A space named ${top.name} is already there: pick another place`);
      taken.add(top.name);
    }
    for (const s of spaces) if (s.settings.folder?.path) folder(s.settings.folder.path, s.name);
    for (const t of tasks) if (t.action.kind === "process" && t.action.cwd) folder(t.action.cwd, name(t.spaceId));
    for (const r of sessions) if (r.cli !== "codex") folder(r.cwd, name(r.spaceId));
    const notes = this.notes(bundle, got, library);
    const shown = [...runs(got, library.names), ...this.libraryRuns(got, library)];
    const names = spaces.map(({ id, name, parentId }) => ({
      id,
      name,
      ...(parentId && handed.spaces.has(parentId) && { parent: parentId }),
    }));
    return {
      blockers: [...new Set(blockers)],
      notes,
      runs: shown,
      spaces: names,
      seen: fingerprint(bundle.machine, got, notes, shown),
      gone: [
        ...spaces.map((s) => s.settings.folder?.path),
        ...sessions.map((r) => r.cwd),
        ...tasks.map((t) => (t.action.kind === "process" ? t.action.cwd : undefined)),
      ].filter((path): path is string => !!path && !existsSync(path)),
    };
  }

  private place(raw: unknown, link: string) {
    const { library } = this.opts.stores;
    const part = LibraryPart.parse(raw);
    const placing = this.placing(link);
    return { part, placing, names: library.names(part, placing) };
  }

  /** Each arriving workflow as its agents get it, and the file of each role that's added, for each space using it. */
  private libraryRuns({ spaces }: ReturnType<typeof read>, { part, placing, names }: Placed): Run[] {
    const { library } = this.opts.stores;
    const of = (ids: readonly string[], what: string, text: string) => {
      const known = ids.flatMap((id) => spaces.find((s) => s.id === id)?.name ?? []);
      return (known.length ? known : ["No space"]).map((space) => ({ space, what, text }));
    };
    return [
      ...part.flows.flatMap((flow) =>
        of(flow.spaces, `Workflow ${names.flows[flow.id]?.name}`, library.read(part, names, flow, placing)),
      ),
      ...part.roles.flatMap(({ id, spaces: by }) => {
        const here = names.roles[id];
        return here?.added ? of(by, `Role file ${here.id}.md`, library.roleText(part, names, id, placing)) : [];
      }),
    ];
  }

  /** What's different for the workflows, roles and schedules here. */
  private libraryNotes({ spaces, tasks }: ReturnType<typeof read>, { part, names }: Placed): string[] {
    const flows = Object.values(names.flows);
    const roles = Object.entries(names.roles);
    const list = (items: string[]) => [...new Set(items)].join(", ");
    const added = part.flows.filter((f) => names.flows[f.id]?.added);
    const auto = added.filter((f) => f.definition.autoStart !== false);
    const unsaved = part.flows.filter((f) => !f.runs && f.definition.fromHost);
    const here = (f: LibraryPart["flows"][number]) => names.flows[f.id]?.name ?? f.definition.name;
    const name = (id: string) => spaces.find((s) => s.id === id)?.name ?? "?";
    const newRoles = roles.flatMap(([, r]) => (r.added ? [r.id] : []));
    const hooked = part.roles.flatMap((r) =>
      names.roles[r.id]?.added && runsCommands(r.text) ? [names.roles[r.id]?.id as string] : [],
    );
    const theirs = added.filter((f) => f.runs && f.definition.fromHost);
    const needed = [
      ...spaces.flatMap((s) => (s.settings.role ? [s.settings.role] : [])),
      ...part.flows.flatMap((f) => rolesOf(f.definition)),
    ];
    const missing = needed.filter((id) => !names.roles[id] && !this.opts.hasRole(id));
    return [
      ...flows
        .filter((f) => f.name !== f.was)
        .map(
          (f) =>
            `A different workflow named ${f.was} is already here, so theirs arrives as ${f.name}. Other mentions of ${f.was} may now mean the one here`,
        ),
      ...roles.flatMap(([id, r]) =>
        r.id === id ? [] : [`A different role ${id} is already here, so theirs arrives as ${r.id}`],
      ),
      ...(newRoles.length
        ? [`New Claude agents on this machine, usable by every session here: ${list(newRoles)}`]
        : []),
      ...(hooked.length ? [`${list(hooked)}: runs commands of its own (hooks or mcpServers in its file)`] : []),
      ...(theirs.length
        ? [`${list(theirs.map(here))}: written by an agent on another machine. Taking it makes it yours`]
        : []),
      ...(auto.length ? [`Any agent here may start these workflows by itself: ${list(auto.map(here))}`] : []),
      ...(unsaved.length ? [`Open and save before they run, as on the old machine: ${list(unsaved.map(here))}`] : []),
      ...(missing.length ? [`Missing role: ${list(missing)}. Copy it here first, or what uses it won't run`] : []),
      ...tasks.flatMap((t) => {
        if (!t.enabled) return [];
        const why = offBecause(t, names);
        return why ? [`${name(t.spaceId)}: schedule ${t.name} ${why}, so it arrives switched off`] : [];
      }),
    ];
  }

  /** The sessions whose conversation can't go on here: their folder or their Claude transcript is gone. */
  private lost({ parts, spaces, sessions }: ReturnType<typeof read>): SessionRecord[] {
    const logs = parts.activity as Record<string, { type: string }[]> | undefined;
    const gone = (path?: string) => !!path && !existsSync(path);
    return sessions.filter(
      (r) =>
        r.cli !== "codex" &&
        (gone(r.cwd) ||
          gone(spaces.find((s) => s.id === r.spaceId)?.settings.folder?.path) ||
          (!!logs?.[r.id]?.some((e) => e.type === "prompt") && !transcriptPath(this.opts.projectsDir, r.id))),
    );
  }

  private notes(bundle: Bundle, got: ReturnType<typeof read>, library: Placed): string[] {
    const { spaces, sessions, tasks, waiting, senders } = got;
    const cap = this.opts.loosestMode();
    const names = (list: string[]) => [...new Set(list)].join(", ");
    const name = (id?: string) => spaces.find((s) => s.id === id)?.name ?? "?";
    const over = (mode?: string) => !!mode && !keepsMode(cap, mode);
    const capped = [
      ...sessions.filter((r) => over(r.mode)).map((r) => name(r.spaceId)),
      ...spaces.filter((s) => over(s.settings.permissionMode)).map((s) => s.name),
    ];
    const codex = sessions.filter((r) => r.cli === "codex").map((r) => name(r.spaceId));
    const sites = spaces.filter((s) => s.settings.siteFolder).map((s) => s.name);
    const gone = spaces.filter((s) => s.settings.folder?.path && !existsSync(s.settings.folder.path));
    const fresh = this.lost(got).map((r) => name(r.spaceId));
    const unrun = tasks.flatMap((t) =>
      t.action.kind === "process" && t.action.cwd && !existsSync(t.action.cwd) ? [name(t.spaceId)] : [],
    );
    return [
      ...(gone.length
        ? [`${names(gone.map((s) => s.name))}: the old folder is gone, so a new, empty one is made`]
        : []),
      ...(fresh.length
        ? [`${names(fresh)}: the agent starts a new conversation and won't remember the chat, which still comes along`]
        : []),
      ...(unrun.length ? [`${names(unrun)}: a schedule's folder is gone`] : []),
      ...(capped.length ? [`${names(capped)}: permission mode lowered to ${MODE_NAMES[cap] ?? cap}`] : []),
      ...unlimitedNotes(bundle.lower, name),
      ...heldNotes(bundle, got, library.names, name),
      ...(sites.length ? [`${names(sites)}: Site pages run here with your full access`] : []),
      ...this.libraryNotes(got, library),
      ...(tasks.some((t) => t.enabled && !offBecause(t, library.names))
        ? ["Schedules that are on stay on. A run due during the move happens once on arrival"]
        : []),
      ...(tasks.length && bundle.zone && bundle.zone !== timeZone()
        ? [`Schedule times are by this machine's clock (${timeZone()}), not ${bundle.zone}`]
        : []),
      "Open tasks arrive stopped",
      ...(waiting.length ? ["Waiting messages are delivered on arrival"] : []),
      ...bundle.cuts,
      ...(codex.length ? [`${names(codex)}: Codex conversations aren't carried, the agent starts a new one`] : []),
      ...this.sendNote(names(senders.map(name))),
      "Not carried: pending wake-ups, past daily goals, What's new",
      "Phone notifications aren't carried: turn them on here",
      "Managers get no briefing on earlier activity",
    ];
  }

  /**
   * What becomes of the spaces that could send notifications there. With All here, every space can anyway; they're
   * added to the chosen ones all the same, for when this side picks those again.
   */
  private sendNote(senders: string): string[] {
    const mode = this.opts.sendMode();
    if (!senders || mode === "all") return [];
    return mode === "some"
      ? [`${senders}: may still send you notifications`]
      : [`${senders}: can't send notifications here, as Admin › Notifications lets no space`];
  }

  private async ask(link: string, body: HandoverAsk): Promise<unknown> {
    const fetch = this.opts.fetch(link);
    const name = this.opts.links.must(link).name;
    if (!fetch) throw new LinkedError(`${name} can't be reached`, 503);
    const res = await fetch(`${LINK_PATH}/handover`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }).catch(() => {
      throw new LinkedError(`${name} can't be reached`, 503);
    });
    if (!res.ok) {
      const said = await readAnswer(res, "a hand-over", 64 * 1024).then(
        () => `${name} answered with ${res.status}`,
        (e) => (e as Error).message,
      );
      throw new LinkedError(said, res.status === 403 ? 403 : 409);
    }
    const most = body.verb === "check" || body.verb === "pull" ? MOST_BUNDLE : 64 * 1024;
    return JSON.parse(await readAnswer(res, "a hand-over", most));
  }

  private async fetchBundle(link: string, body: HandoverAsk): Promise<Bundle> {
    const read = Bundle.safeParse(await this.ask(link, body));
    if (!read.success) throw new LinkedError("Update both Meatspaces first", 409);
    return read.data;
  }

  private keep(job: Job): Job {
    this.job = job;
    writeJsonFile(this.jobFile, job);
    return job;
  }
}

const MODE_NAMES: Record<string, string> = { plan: "Plan", default: "Ask", acceptEdits: "Accept edits", auto: "Auto" };
/** Which spaces a level held back there and not here: one line for each level, with names while they're few. */
export const unlimitedNotes = (lower: Bundle["lower"], name: (id: string) => string) =>
  [...new Set(lower.map((l) => l.level))].map((level) => {
    const held = lower.filter((l) => l.level === level);
    const who = held.length > 5 ? `${held.length} spaces` : held.map((l) => name(l.space)).join(", ");
    return `${who}: no longer limited to ${LEVEL_NAMES[level]} toward other spaces`;
  });

/** The schedules that arrive on and whose runs only ask, as who wrote their words isn't coming. */
function heldNotes(
  { machine }: Bundle,
  { handed, tasks }: ReturnType<typeof read>,
  names: Names,
  name: (id: string) => string,
): string[] {
  // Which link it is changes nothing of who is held.
  const origin = arrivingOrigin(handed.spaces, "old", machine);
  return tasks.flatMap((t) =>
    t.enabled &&
    !offBecause(t, names) &&
    t.action.kind !== "process" &&
    !t.link &&
    t.fromHost !== undefined &&
    origin(t.fromHost, t.spaceId) !== undefined
      ? [
          `${name(t.spaceId)}: schedule ${t.name} was written by an agent that can only chat here, so each run asks you instead of doing it. Edit its prompt to make it yours`,
        ]
      : [],
  );
}

const LEVEL_NAMES = { isolated: "Isolated", "replies-only": "Replies only", "chat-only": "Chat only", full: "Full" };

/** Where what a handed Site's pages stored is kept for it opened here. */
const SEEDS = "handed-site-storage";
const Items = z.array(z.tuple([z.string(), z.string()]));
const SEED_SCRIPT = `(space, items) => {
  const done = "meatspace.seeded." + space;
  if (localStorage.getItem(done) !== null) return;
  for (const [key, value] of items) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  localStorage.setItem(done, "1");
}`;

/** How long the status still says what was taken. */
const SAID_MS = 60 * 60_000;

const Spaces = z.array(z.custom<Space>((s) => typeof s === "object" && s !== null));

/**
 * The bundle's parts, with what's handed worked out here from its space records, never from a list it gives: only the
 * agents of those spaces and their logs and schedules.
 */
function read(bundle: Bundle) {
  const spaces = Spaces.parse(bundle.parts.spaces);
  const ids = new Set(spaces.map((s) => z.uuid().parse(s.id)));
  const sessions = (bundle.parts.sessions as SessionRecord[]).filter((r) => r.spaceId && ids.has(r.spaceId));
  const tasks = (bundle.parts.tasks as MovedTask[]).filter((t) => ids.has(t.spaceId));
  const logs = bundle.parts.activity as Record<string, { type: string; spaceId?: string }[]>;
  const mine = new Set([...sessions.map((r) => r.id), ...tasks.map((t) => `task-${t.id}`)]);
  for (const [id, events] of Object.entries(logs)) if (ofSpaces(events, ids)) mine.add(id);
  // A Codex session lives in its own home there: the space's next message makes a new one here.
  // A Codex session has no record here, so nothing may be left waiting for it (the giving side refuses that).
  const arriving = sessions.filter((r) => r.cli !== "codex");
  const handed: Handed = { spaces: ids, sessions: new Set(arriving.map((r) => r.id)), logs: mine };
  const inbox = (bundle.parts.inbox ?? []) as { to: string; kind: string; text?: string; deliveredAt?: string }[];
  const waiting = inbox.filter((e) => !e.deliveredAt && handed.sessions.has(e.to));
  const parts: Record<string, unknown> = { ...bundle.parts, sessions: arriving };
  const senders = ((bundle.parts.senders ?? []) as string[]).filter((id) => ids.has(id));
  return { parts, handed, spaces, sessions, tasks, waiting, senders };
}

type Run = { space: string; what: string; text: string };

/** The arriving workflows and roles, and where each goes. */
type Placed = { part: LibraryPart; placing: Placing; names: Names };

/** Why a schedule can't run here, if it can't. */
function offBecause(task: MovedTask, names: Names): string | undefined {
  if (task.elsewhere) return "runs its command on a machine that isn't coming";
  if (task.action.kind === "workflow" && !names.flows[task.action.workflow])
    return "runs a workflow that no longer exists";
  return undefined;
}

/** What runs here on the other side's word, to be read before it's taken. */
function runs({ spaces, sessions, tasks, waiting }: ReturnType<typeof read>, names: Names): Run[] {
  const name = (id?: string) => spaces.find((s) => s.id === id)?.name ?? "?";
  const of = (session: string) => name(sessions.find((r) => r.id === session)?.spaceId);
  return [
    ...spaces.flatMap(({ name: space, settings: { preamble, folder, agentCli, model } }) => {
      const set = [
        folder?.path && `Folder ${folder.path}`,
        agentCli && agentCli !== "claude" && `Agent ${agentCli}`,
        model && `Model ${model}`,
      ].filter(Boolean);
      return [
        ...(preamble ? [{ space, what: "Context, sent with your first message", text: preamble }] : []),
        ...(set.length ? [{ space, what: "Settings", text: set.join("\n") }] : []),
      ];
    }),
    ...sessions.flatMap(({ spaceId, role, handover }) => [
      ...(role
        ? [
            {
              space: name(spaceId),
              what: `Role ${role.settings.name} · ${role.settings.tools ? `tools: ${role.settings.tools.join(", ")}` : "all tools"}`,
              text: role.settings.prompt,
            },
          ]
        : []),
      ...(handover ? [{ space: name(spaceId), what: "Carried into its conversation", text: handover }] : []),
    ]),
    ...waiting.map((e) => ({ space: of(e.to), what: "Waiting message", text: renamedIn(names, e.text ?? "") })),
    ...tasks.map((t) => ({
      space: name(t.spaceId),
      what: [
        `Schedule ${t.name}`,
        t.schedule,
        t.enabled && !offBecause(t, names) ? "on" : "off",
        ...(t.action.kind === "process" && t.action.cwd ? [`in ${t.action.cwd}`] : []),
      ].join(" · "),
      text:
        t.action.kind === "process"
          ? t.action.command
          : t.action.kind === "prompt"
            ? renamedIn(names, t.action.text)
            : `Workflow ${names.flows[t.action.workflow]?.name ?? t.action.workflow}`,
    })),
  ];
}

/** What was shown, and all of what's taken that decides what runs: a bundle that differs in it isn't the one read. */
function fingerprint(
  machine: string | undefined,
  { parts, spaces, sessions, tasks, waiting, senders }: ReturnType<typeof read>,
  notes: string[],
  shown: Run[],
) {
  const of = [
    spaces.map(({ id, name, parentId, settings }) => [id, name, parentId, settings]),
    sessions.map((r) => [r.id, r.spaceId, r.cli, r.cwd, r.mode, r.model, r.role, r.handover]),
    // Not their clocks, which go on until the pull.
    tasks.map(({ clock: _, ...t }) => t),
    parts.library,
    waiting.map((e) => [e.to, e.kind, e.text]),
    senders,
    notes,
    shown,
    // Whose words arrive as this machine's own.
    machine,
  ];
  return createHash("sha256").update(JSON.stringify(of)).digest("hex");
}
