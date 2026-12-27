import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import {
  AbsolutePath,
  AGENT_CLIS,
  type AgentSession,
  DEFAULT_AGENT_CLI,
  formatBytes,
  HOME_SPACE_ID,
  type LoosestMode,
  type MachineLevel,
  type MachineMoveCheck,
  type MachineMoveRequest,
  type MachineMoveStatus,
  type Space,
  SpaceFolder,
  SpaceId,
  type Task,
} from "@meatspace/shared";
import { z } from "zod";
import { allowsMode } from "../agents/cli/loosest";
import { type CommandPrefix, quote } from "../agents/host-exec";
import { type AgentManager, SessionPlace } from "../agents/manager";
import { hostOf, isMeatspaceHost, isRemote, remoteHostOf } from "../agents/off-machine";
import { projectName, transcriptPath, writeMovedTranscript } from "../agents/transcripts";
import { JobFile } from "../job-file";
import { runThere } from "../machines/copy";
import { LEVEL_NAMES, type MachineLevels } from "../machines/levels";
import type { SpaceAgents } from "./agent";
import { contentsOf, copyFolder, gitDirs, repoOf, sendFolder } from "./folder-copy";
import { foldersLeft, type SpaceFolders } from "./folders";
import { BadSpaceChangeError, type SpaceStore } from "./store";

/** A move as it's kept on disk, so one that a stop of the server cuts off is undone, or finished, at the next start. */
const Job = z.object({
  id: z.string(),
  /** The space the user moved. */
  root: SpaceId,
  host: z.string(),
  /**
   * `copying`: nothing here has changed. `switching`: the spaces are being pointed at the other machine. `switched`: all of
   * them run there. `undone`: only what's in `made` is left to remove.
   */
  phase: z.enum(["copying", "switching", "switched", "undone"]),
  /** What it made on the other machine. */
  made: z.array(AbsolutePath),
  /** The spaces as they were. */
  spaces: z.array(
    z.object({
      id: SpaceId,
      host: z.string().optional(),
      folder: SpaceFolder.optional(),
      folders: z.record(z.string(), SpaceFolder).optional(),
      permissionMode: z.string().optional(),
      session: z.object({ id: z.string(), place: SessionPlace }).optional(),
    }),
  ),
});
type Job = z.infer<typeof Job>;

export type MachineMovesOptions = {
  spaces: SpaceStore;
  folders: SpaceFolders;
  spaceAgents: Pick<SpaceAgents, "isStarting" | "createForMove">;
  agents: AgentManager;
  machines: {
    connected(name: string): boolean;
    loosestMode(name: string): LoosestMode;
    on(event: "change", listener: (name: string) => void): unknown;
  };
  levels: Pick<MachineLevels, "of">;
  /** The user's own way to run commands on the machine. */
  prefixOf: (host: string) => CommandPrefix | undefined;
  schedules: () => readonly Pick<Task, "action" | "enabled" | "spaceId">[];
  terminals: (spaceId: string) => Promise<readonly unknown[]>;
  /** Why no move may start now, if so. */
  notNow: () => string | undefined;
  dataDir: string;
  claudeDir: string;
  /** Meatspace's own folders and the agent CLIs': a folder one of them is in never goes anywhere. */
  ownFolders: readonly string[];
};

/** A space to move: its folder here, if it has one, and its agent, if it has one. */
type Member = { space: Space; folder?: string | undefined; session?: AgentSession | undefined };
type Moved = { path: string; real: string } & Awaited<ReturnType<typeof copyFolder>>;

const MODE_NAMES: Record<string, string> = {
  default: "Ask",
  acceptEdits: "Accept edits",
  auto: "Auto",
  bypassPermissions: "Bypass",
};

/** What a machine's level means for an agent moved there. */
const LEVEL_MEANS: Record<MachineLevel, string> = {
  isolated: "agents there can't send other agents anything, not even replies.",
  "replies-only": "agents there can only answer agents that message them first.",
  "chat-only":
    "agents there can message any agent, but can't use Meatspace's API, for example to manage spaces. Other agents are told not to do that, run commands or change files for them.",
  full: "agents there can do everything an agent on this machine can, including running commands here.",
};

const isHere = (space: Space) => !isRemote(space.settings);
const isIn = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
const cliOf = (session: AgentSession) => session.cli ?? DEFAULT_AGENT_CLI;
const saying = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The machine's Claude folder (as its client was told), the free space where new folders go, and what the Claude folder has. */
const askThere = (root: string) => `
set=$(sed -n 's/.*"CLAUDE_CONFIG_DIR" *: *"\\([^"]*\\)".*/\\1/p' "\${XDG_DATA_HOME:-$HOME/.local/share}/meatspace-client/service.json" 2>/dev/null | head -n 1)
claude=\${set:-\${CLAUDE_CONFIG_DIR:-$HOME/.claude}}
printf '%s\\n' "$claude"
df -Pk ${quote(root)} | awk 'NR == 2 { print $(NF - 2) }'
for name in CLAUDE.md skills; do if [ -e "$claude/$name" ]; then echo "$name"; fi; done`;

/**
 * Moves spaces from this machine to another: their folders and Claude chats are copied there over the user's own SSH, and
 * their agents go on there under the same ids, so all that's kept here about them (inbox, log, tasks) still fits. Nothing
 * on this machine is removed, so a move that fails is undone by pointing the spaces back.
 */
export class MachineMoves {
  private readonly jobs: JobFile<Job>;
  private readonly statuses: { spaces: string[]; status: NonNullable<MachineMoveStatus> }[] = [];
  private running?: { stop: AbortController; ended: Promise<void> } | undefined;
  private readonly releases: (() => void)[] = [];
  /** The removals of what undone moves made that are under way, by the move. */
  private readonly removing = new Map<string, Promise<void>>();

  constructor(private readonly opts: MachineMovesOptions) {
    this.jobs = new JobFile(join(opts.dataDir, "moves.json"), Job);
    opts.machines.on("change", (host) => void this.tidy(host));
  }

  get isMoving() {
    return !!this.running;
  }

  status(spaceId: string): MachineMoveStatus {
    this.opts.spaces.get(spaceId);
    return this.statuses.find((s) => s.spaces.includes(spaceId))?.status ?? null;
  }

  async check(spaceId: string, req: MachineMoveRequest): Promise<MachineMoveCheck> {
    return (await this.look(spaceId, this.members(spaceId, req), req)).check;
  }

  /** Starts the move; `status` tells how it goes. */
  start(spaceId: string, req: MachineMoveRequest) {
    const { spaces, notNow } = this.opts;
    const why = this.running ? "another space is being moved: wait until that's done" : notNow();
    if (why) throw new BadSpaceChangeError(why);
    const members = this.members(spaceId, req);
    if (!isHere(spaces.get(spaceId))) throw new BadSpaceChangeError("only a space on this machine can be moved");
    const stop = new AbortController();
    // `move` ends this itself, always after its first wait.
    this.running = { stop, ended: this.move(spaceId, members, req, stop.signal) };
  }

  /** Before the server stops: ends the move, which is undone. */
  async stop() {
    this.running?.stop.abort(new Error("Meatspace was stopped during the move"));
    await Promise.race([this.running?.ended, new Promise((r) => setTimeout(r, 5_000).unref())]);
  }

  /**
   * At a start, before anything is asked of the agents: undoes a move that the last stop cut off. One where every space
   * already ran there is finished once `goOn` is called; until then nothing is sent to those.
   */
  async recover() {
    await rm(join(this.opts.dataDir, "moves"), { recursive: true, force: true });
    for (const job of this.jobs.cutOff) {
      if (job.phase === "undone") continue;
      const ids = job.spaces.map((s) => s.id);
      if (job.phase === "switched") {
        this.releases.push(this.opts.agents.holdForMove(ids, job.host));
        continue;
      }
      await this.undo(job);
      this.say(ids.length ? ids : [job.root], {
        state: "failed",
        host: job.host,
        error: "Meatspace restarted during the move",
      });
    }
  }

  /** Once messages are delivered again: finishes what `recover` left. */
  async goOn() {
    for (const job of this.jobs.cutOff) {
      if (job.phase === "switched") await this.finish(job);
      void this.tidy(job.host);
    }
    for (const release of this.releases.splice(0)) release();
  }

  /** The spaces that move: the space, its subspaces here, and those that use the folder of one of them, as asked. */
  private members(spaceId: string, { subspaces, sharing }: MachineMoveRequest): Member[] {
    const { spaces, agents } = this.opts;
    const root = spaces.get(spaceId);
    const below = subspaces ? this.below(spaceId) : [];
    const chosen = [root, ...below];
    return [...chosen, ...(sharing ? this.sharing(chosen) : [])].map((space) => ({
      space,
      folder: space.settings.folder?.path,
      session: agents.ofSpace(space.id),
    }));
  }

  private below(spaceId: string): Space[] {
    const { spaces } = this.opts;
    return [...spaces.subtree(spaceId)].flatMap((id) =>
      id !== spaceId && isHere(spaces.get(id)) ? spaces.get(id) : [],
    );
  }

  /** The other spaces here that use the folder of one of these. */
  private sharing(these: readonly Space[]): Space[] {
    const used = new Set(these.flatMap((s) => s.settings.folder?.path ?? []));
    return this.opts.spaces
      .list()
      .filter((s) => isHere(s) && s.settings.folder?.path && used.has(s.settings.folder.path) && !these.includes(s));
  }

  /** What the move would do, and what it needs to know of the other machine. */
  private async look(
    spaceId: string,
    members: Member[],
    { host, subspaces: withBelow }: MachineMoveRequest,
    signal?: AbortSignal,
  ): Promise<{ check: MachineMoveCheck; claudeThere?: string | undefined }> {
    const { spaces, agents, machines, prefixOf, schedules, claudeDir, ownFolders } = this.opts;
    const blockers = new Points(members.length);
    const warnings = new Points(members.length);
    const moving = members.map((m) => m.space);
    const root = spaces.get(spaceId);
    let files = 0;
    let bytes = 0;
    const left = this.sharing(moving).map((s) => s.name);
    const below = this.below(spaceId);
    const check = () => ({
      spaces: moving.map(({ id, name }) => ({ id, name })),
      subspaces: below.length,
      sharing: this.sharing([root, ...(withBelow ? below : [])]).map((s) => s.name),
      files,
      bytes,
      blockers: blockers.list(),
      warnings: warnings.list(),
    });

    if (!isHere(root)) {
      blockers.push(`It's on ${hostOf(root.settings)}: only a space on this machine can be moved.`);
      return { check: check() };
    }
    if (moving.some((s) => s.id === HOME_SPACE_ID)) blockers.push("Home stays on this machine.");
    if (left.length)
      blockers.push(`${left.join(", ")} ${left.length > 1 ? "use" : "uses"} the same folder: move it along too.`);
    for (const m of members) {
      const busy = this.busy(m);
      if (busy) blockers.push(busy, m);
      if (schedules().some((t) => t.spaceId === m.space.id && t.enabled && t.action.kind === "process"))
        blockers.push("A schedule of its runs a command, which only works on this machine. Turn it off first.", m);
      // Switched back here in its settings without a restart: this machine doesn't have that chat.
      const at = m.session && remoteHostOf(m.session);
      if (at) blockers.push(`Its agent still runs on ${at}. Restart the agent first.`, m);
      try {
        const path = this.opts.folders.pathOf(m.space.id);
        m.folder = path && agents.resolveFolder(path);
        if (m.session && !(m.folder && isIn(m.session.cwd, m.folder)))
          warnings.push(
            `Its agent works in ${m.session.cwd}, which isn't its folder: what's there doesn't go along.`,
            m,
          );
      } catch (e) {
        blockers.push(`Its folder can't be used: ${saying(e)}.`, m);
      }
    }

    // As the folders of the spaces are.
    const own = ownFolders.filter((f) => existsSync(f)).map((f) => realpathSync(f));
    const folders = new Map(members.flatMap((m) => (m.folder ? [[m.folder, m] as const] : [])));
    for (const [folder, m] of folders) {
      if (own.some((f) => isIn(f, folder))) {
        blockers.push("Its folder has Meatspace's own files or the agents' logins in it.", m);
        continue;
      }
      try {
        const [contents, repo] = [await contentsOf(folder), await repoOf(folder)];
        files += contents.files;
        bytes += contents.bytes + (repo.bytes ?? 0);
        if (repo.blocker) blockers.push(repo.blocker, m);
        if (repo.warning) warnings.push(repo.warning, m);
        for (const name of new Set(contents.skipped.map((path) => basename(path))))
          warnings.push(`${name} has to be installed again there.`, m);
        const inside = contents.gitFiles.map((path) => dirname(path));
        if (inside.length)
          warnings.push(`These worktrees in its folder lose their git repo there: ${some(inside)}.`, m);
      } catch (e) {
        blockers.push(`Not everything in its folder can be read: ${saying(e)}.`, m);
      }
      const nested = spaces.list().filter((s) => isHere(s) && s.settings.folder?.path?.startsWith(`${folder}/`));
      if (nested.length)
        warnings.push(
          `The folders of ${some(nested.map((s) => s.name))} are inside its own, so they're copied too.`,
          m,
        );
    }

    const prefix = prefixOf(host);
    let claudeThere: string | undefined;
    if (isMeatspaceHost(host)) blockers.push("It's on this machine already.");
    else if (!prefix || !machines.connected(host)) blockers.push(`${host} isn't connected through Meatspace's client.`);
    else
      try {
        const clis = new Set(members.flatMap(({ session }) => (session ? cliOf(session) : [])));
        for (const cli of clis) await agents.reach(host, cli);
        const { work, root } = agents.remoteFolders(host);
        const [claude = "", free = "", ...has] = (await runThere(prefix, askThere(root), signal && { signal })).split(
          "\n",
        );
        claudeThere = AbsolutePath.parse(claude);
        const needed = bytes * 1.05;
        if (Number(free) * 1024 < needed)
          blockers.push(
            `There isn't enough room on ${host}: ${formatBytes(Number(free) * 1024)} free, ${formatBytes(needed)} needed.`,
          );
        const missing = ["CLAUDE.md", "skills"].filter(
          (name) => existsSync(join(claudeDir, name)) && !has.includes(name),
        );
        if (missing.length)
          warnings.push(`Your global ${missing.join(" and ")} ${missing.length > 1 ? "aren't" : "isn't"} on ${host}.`);
        const loggedOut = (await work.clis()).filter((c) => clis.has(c.id) && c.status !== "ready");
        for (const { id } of loggedOut) warnings.push(`${AGENT_CLIS[id]} isn't logged in on ${host}.`);
      } catch (e) {
        blockers.push(`${host} can't take it: ${saying(e)}.`);
      }

    for (const m of members) {
      const { settings } = m.space;
      if (settings.permissionMode && this.modeOn(host, settings.permissionMode) !== settings.permissionMode)
        warnings.push(
          `Runs in ${MODE_NAMES[this.modeOn(host, settings.permissionMode)]} there: ${host} doesn't allow ${MODE_NAMES[settings.permissionMode] ?? "its permission mode"}.`,
          m,
        );
      if (m.session && cliOf(m.session) !== "claude")
        warnings.push("Its agent starts a new conversation there, with a summary of this one.", m);
      if (settings.siteFolder)
        warnings.push(
          agents.hostInfo().find((h) => h.name === host)?.sitesAddress
            ? "On its Site, what uses the chat or Meatspace itself stops working."
            : `Its Site can't be opened until ${host} has an address for Sites in Admin › Hosts.`,
          m,
        );
      const open = (await this.opts.terminals(m.space.id).catch(() => [])).length;
      if (open)
        warnings.push(
          `${open === 1 ? "Its open terminal stays" : `Its ${open} open terminals stay`} on this machine.`,
          m,
        );
    }
    const staying = this.below(spaceId).filter((s) => !moving.includes(s)).length;
    if (staying)
      warnings.push(`${staying === 1 ? "Its subspace stays" : `Its ${staying} subspaces stay`} on this machine.`);
    const level = this.opts.levels.of(host);
    warnings.push(
      `${host} is set to ${LEVEL_NAMES[level]}: ${LEVEL_MEANS[level]} You can change it in Admin\u00a0›\u00a0Hosts.`,
    );
    warnings.push("Programs, logins, MCP servers and hooks set up on this machine don't come along.");
    return { check: check(), claudeThere };
  }

  /**
   * Puts the space's agent to sleep, unless it got busy since it was looked at, and has one that works elsewhere go on
   * in the space's folder, as a restart would.
   */
  private async stopForMove(member: Member) {
    const { agents, folders, spaces } = this.opts;
    const { space, session } = member;
    if (!session) return;
    const busy = this.busy(member);
    if (busy) throw new Error(busy);
    await agents.sleepNow(session.id);
    member.folder ??= agents.resolveFolder(folders.ensure(space.id));
    member.space = spaces.get(space.id);
    if (isIn(session.cwd, member.folder)) return;
    agents.followSpaceFolder(session.id);
    member.session = { ...session, cwd: agents.placeOf(session.id).cwd };
    // The chat's new place there is worked out from where it is in the folder.
    if (!isIn(member.session.cwd, member.folder)) throw new Error("Its agent couldn't be restarted in its folder.");
  }

  /** Why the space's agent can't stop now, if so. */
  private busy({ space, session: known }: Member): string | undefined {
    const { agents, spaceAgents } = this.opts;
    if (spaceAgents.isStarting(space.id)) return "Its agent is starting.";
    const session = known && agents.get(known.id);
    if (!session) return undefined;
    if (session.waiting) return "Its agent waits for your answer.";
    if (session.state === "running" || session.ownTurn) return "Its agent is working.";
    if (session.background) return "Its agent has work running in the background.";
    if (session.loginRequired) return "Its agent waits for a login.";
    if (agents.wakesAt(session.id)) return "Its agent has set itself to wake up later.";
    return undefined;
  }

  /** The mode a space in `mode` runs in there. */
  private modeOn(host: string, mode: string): string {
    const loosest = this.opts.machines.loosestMode(host);
    if (allowsMode(loosest, mode)) return mode;
    return allowsMode(loosest, "auto") ? "auto" : loosest;
  }

  private say(spaces: string[], status: NonNullable<MachineMoveStatus>) {
    const kept = this.statuses.filter((s) => !s.spaces.some((id) => spaces.includes(id)));
    this.statuses.splice(0, this.statuses.length, ...kept, { spaces, status });
  }

  private async move(root: string, members: Member[], req: MachineMoveRequest, signal: AbortSignal) {
    const { agents, dataDir } = this.opts;
    const { host } = req;
    const ids = members.map((m) => m.space.id);
    const progress = { state: "moving" as const, host, step: "checking" as const, bytes: 0, total: 0 };
    this.say(ids, progress);
    // Before it's looked at: nothing may start meanwhile.
    const release = agents.holdForMove(ids, host);
    let job: Job = { id: randomUUID(), root, host, phase: "copying", made: [], spaces: [] };
    const staging = join(dataDir, "moves", job.id);
    let ending: MachineMoveStatus = null;
    try {
      const { check, claudeThere } = await this.look(root, members, req, signal);
      if (check.blockers.length || !claudeThere) throw new Error(check.blockers.join(" "));
      // What an earlier try left there is where this one copies to.
      await this.tidy(host);
      if (this.leftOn(host).length) throw new Error(`what an earlier try left on ${host} can't be removed`);
      const asleep = new Set(members.flatMap(({ session: s }) => (s && agents.placeOf(s.id).asleep ? s.id : [])));
      // Loaded or asleep from here on, as nothing can wake them.
      for (const member of members) await this.stopForMove(member);
      const save = (change: Partial<Job>) => {
        const changed = { ...job, ...change };
        this.jobs.put(changed);
        job = changed;
      };
      save({});
      let bytes = 0;
      const step = (step: "files" | "chat" | "starting") =>
        this.say(ids, { ...progress, step, bytes, total: Math.max(check.bytes, bytes) });
      step("files");
      const moved = await this.copyFolders(members, host, {
        staging,
        signal,
        made: (path) => save({ made: [...job.made, path] }),
        onBytes: (n) => {
          bytes += n;
          step("files");
        },
      });
      step("chat");
      const attached = await this.copyChats(members, moved, claudeThere, {
        host,
        staging,
        signal,
        made: (path) => save({ made: [...job.made, path] }),
      });
      // Each may have changed since it was copied.
      for (const { mustBeAsCopied } of moved.values()) await mustBeAsCopied();
      signal.throwIfAborted();
      this.mustBeAsBefore(members);
      step("starting");
      save({ phase: "switching", spaces: members.map((m) => this.snapshot(m)) });
      await this.switchOver(members, host, moved, attached, signal);
      save({ phase: "switched" });
      await this.finish(job);
      for (const id of asleep) if (agents.get(id)) await agents.sleepNow(id).catch(() => undefined);
      ending = { state: "done", host, copies: [...moved.keys()] };
    } catch (e) {
      console.error(`moving a space to ${host}:`, e);
      ending = { state: "failed", host, error: saying(signal.aborted ? signal.reason : e) };
      if (this.jobs.has(job.id) && job.phase !== "switched") await this.undo(job);
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      release();
      // Last: once it's said, another can start.
      this.running = undefined;
      if (ending) this.say(ids, ending);
    }
  }

  /** Copies each folder to a new one there; by its path here. */
  private async copyFolders(
    members: Member[],
    host: string,
    { made, ...copying }: Copying & { onBytes: (bytes: number) => void },
  ): Promise<Map<string, Moved>> {
    const prefix = this.prefix(host);
    const { work, root } = this.opts.agents.remoteFolders(host);
    const moved = new Map<string, Moved>();
    for (const { space, folder } of members) {
      if (!folder || moved.has(folder)) continue;
      const path = AbsolutePath.parse(await work.makeFolder(root, space.name));
      made(path);
      // Claude Code goes by where it really is.
      const real = AbsolutePath.parse(
        await runThere(prefix, `cd -- ${quote(path)} && pwd -P`, { signal: copying.signal }),
      );
      moved.set(folder, { path, real, ...(await copyFolder(prefix, folder, path, copying)) });
    }
    return moved;
  }

  /** Copies the attachments, and the transcripts and notes Claude Code keeps. Returns where each space's attachments went. */
  private async copyChats(
    members: Member[],
    moved: ReadonlyMap<string, Moved>,
    claudeThere: string,
    { host, staging, signal, made }: Copying & { host: string },
  ): Promise<Map<string, string>> {
    const prefix = this.prefix(host);
    const { work } = this.opts.agents.remoteFolders(host);
    const list = join(staging, "paths");
    const attached = new Map<string, string>();
    for (const { space } of members) {
      const from = this.attachments(space.id);
      if (!existsSync(from)) continue;
      const to = AbsolutePath.parse(await work.attachmentsDir(space.id));
      await this.making(host, to, { made, signal });
      await sendFolder(prefix, from, to, { list, signal });
      attached.set(space.id, to);
    }
    const projects = join(staging, "projects");
    const names = new Set<string>();
    for (const { folder, session } of members) {
      const at = folder && moved.get(folder);
      if (!at) continue;
      const memory = await this.memoryOf(folder);
      if (memory) {
        const name = projectName(at.real);
        await cp(memory, join(projects, name, "memory"), { recursive: true });
        names.add(name);
      }
      if (!session || !this.hasChat(session)) continue;
      const name = projectName(join(at.real, relative(folder, session.cwd)));
      await writeMovedTranscript(this.projectsHere, session.id, {
        from: folder,
        to: at.real,
        out: join(projects, name),
      });
      names.add(name);
    }
    for (const name of names) await this.making(host, join(claudeThere, "projects", name), { made, signal });
    if (names.size) await sendFolder(prefix, projects, join(claudeThere, "projects"), { list, signal });
    return attached;
  }

  private get projectsHere() {
    return join(this.opts.claudeDir, "projects");
  }

  private attachments(spaceId: string) {
    return join(this.opts.dataDir, "attachments", spaceId);
  }

  /** Whether the session's conversation can go on elsewhere: Claude Code's, once it has one. */
  private hasChat(session: AgentSession): boolean {
    return cliOf(session) === "claude" && !!transcriptPath(this.projectsHere, session.id);
  }

  /** Claude Code's notes for the folder, which a worktree has with its repo's own folder. */
  private async memoryOf(folder: string): Promise<string | undefined> {
    const common = await gitDirs(folder).then(
      (dirs) => [dirname(dirs.common)],
      () => [],
    );
    return [folder, ...common].map((f) => join(this.projectsHere, projectName(f), "memory")).find((m) => existsSync(m));
  }

  /** The user can change or delete a space while it's copied. */
  private mustBeAsBefore(members: Member[]) {
    const { spaces, agents } = this.opts;
    for (const { space, session } of members) {
      const now = spaces.has(space.id) ? spaces.get(space.id) : undefined;
      const same =
        now &&
        isHere(now) &&
        now.settings.folder?.path === space.settings.folder?.path &&
        agents.ofSpace(space.id)?.id === session?.id;
      if (!same) throw new Error(`${space.name} was changed during the move`);
    }
  }

  private snapshot({ space, session }: Member): Job["spaces"][number] {
    const { host, folder, folders, permissionMode } = this.opts.spaces.get(space.id).settings;
    const place = session && this.opts.agents.placeOf(session.id);
    return {
      id: space.id,
      host,
      folder,
      folders,
      permissionMode,
      ...(session && place && { session: { id: session.id, place } }),
    };
  }

  /** Points the spaces at the other machine and has their agents start there, one by one. */
  private async switchOver(
    members: Member[],
    host: string,
    moved: ReadonlyMap<string, Moved>,
    attached: ReadonlyMap<string, string>,
    signal: AbortSignal,
  ) {
    const { spaces, spaceAgents, agents } = this.opts;
    const starts: (() => Promise<unknown>)[] = [];
    for (const { space, folder, session } of members) {
      const { settings } = spaces.get(space.id);
      const at = folder ? moved.get(folder) : undefined;
      // One Meatspace didn't make there on its own, or whose branch isn't in a repo of ours there, isn't ours to delete.
      const kind =
        settings.folder?.kind === "auto" || settings.folder?.kind === "new-repo" ? settings.folder.kind : "existing";
      const { permissionMode } = settings;
      spaces.change(space.id, {
        settings: {
          host,
          folders: foldersLeft(settings),
          folder: at ? { kind, path: at.path } : { kind: "auto" },
          ...(permissionMode && { permissionMode: this.modeOn(host, permissionMode) }),
        },
      });
      if (!session || !at || !folder) continue;
      const note = noteFor({ host, folder, at, from: this.attachments(space.id), to: attached.get(space.id) });
      if (!this.hasChat(session)) {
        starts.push(() => spaceAgents.createForMove(space.id, note));
        continue;
      }
      const place = agents.placeOf(session.id);
      agents.setPlace(session.id, {
        ...place,
        host,
        cwd: join(at.path, relative(folder, session.cwd)),
        mode: place.mode && this.modeOn(host, place.mode),
        handover: [place.handover, note].filter(Boolean).join("\n\n"),
      });
      starts.push(() => agents.open(session.id, { moving: true }));
    }
    for (const start of starts) {
      signal.throwIfAborted();
      await start();
    }
  }

  /** The new agents of the move's spaces take over from the old ones. */
  private async finish(job: Job) {
    const { agents } = this.opts;
    for (const { id, session } of job.spaces) {
      const fresh = this.freshOf(id, session?.id);
      if (session && fresh && agents.get(session.id))
        await agents
          .end(session.id, { replacedBy: fresh.id })
          .catch((e) => console.error("ending a moved space's old agent:", e));
    }
    this.jobs.remove(job.id);
  }

  /** The agent the move started for the space, beside the one it had. */
  private freshOf(spaceId: string, old: string | undefined): AgentSession | undefined {
    return old === undefined ? undefined : this.opts.agents.list().find((s) => s.spaceId === spaceId && s.id !== old);
  }

  /** Has the spaces run here again as they did, and removes what was made there. */
  private async undo(job: Job) {
    const { spaces, agents } = this.opts;
    // Each by itself: what goes wrong with one mustn't leave the others there.
    const stuck: Job["spaces"] = [];
    for (const space of job.spaces) {
      const { id, host, folder, folders, permissionMode, session } = space;
      try {
        const fresh = this.freshOf(id, session?.id);
        if (fresh) await agents.end(fresh.id);
        if (spaces.has(id)) spaces.change(id, { settings: { host, folder, folders, permissionMode } });
        if (session && agents.get(session.id)) agents.setPlace(session.id, session.place);
      } catch (e) {
        console.error(`undoing the move of space ${id}:`, e);
        stuck.push(space);
      }
    }
    // Tried again at the next start: until then what was made there stays, as they still run on it.
    if (stuck.length) return this.jobs.put({ ...job, spaces: stuck });
    if (job.made.length) this.jobs.put({ ...job, phase: "undone", spaces: [] });
    else this.jobs.remove(job.id);
    void this.tidy(job.host);
  }

  /** Removes what undone moves made on the machine, now if it can be reached, else when it next can. */
  private async tidy(host: string) {
    const prefix = this.opts.prefixOf(host);
    if (!prefix || !this.opts.machines.connected(host)) return;
    await Promise.all(
      this.leftOn(host).map(({ id, made: all }) => {
        // A space started there since has its attachments where the move had put them.
        const made = all.filter((path) => !this.isOn(host, basename(path)));
        const removing =
          this.removing.get(id) ??
          (made.length ? runThere(prefix, `rm -rf -- ${made.map(quote).join(" ")}`) : Promise.resolve())
            .then(
              () => this.jobs.remove(id),
              (e) => console.error(`removing what a move left on ${host}:`, e),
            )
            .finally(() => this.removing.delete(id));
        this.removing.set(id, removing);
        return removing;
      }),
    );
  }

  private isOn(host: string, spaceId: string) {
    const { spaces } = this.opts;
    return spaces.has(spaceId) && hostOf(spaces.get(spaceId).settings) === host;
  }

  private leftOn(host: string) {
    return this.jobs.list().filter((j) => j.host === host && j.phase === "undone");
  }

  /** Notes what the move is about to make, unless it's there from before: then it isn't the move's to remove. */
  private async making(host: string, path: string, { made, signal }: Pick<Copying, "made" | "signal">) {
    if (!(await runThere(this.prefix(host), `if [ -e ${quote(path)} ]; then echo there; fi`, { signal }))) made(path);
  }

  private prefix(host: string): CommandPrefix {
    const prefix = this.opts.prefixOf(host);
    if (!prefix) throw new Error(`${host} isn't one of the hosts any more`);
    return prefix;
  }
}

type Copying = { staging: string; signal: AbortSignal; made: (path: string) => void };

/** What the agent is told with the first message it gets there. */
function noteFor(o: { host: string; folder: string; at: Moved; from: string; to?: string | undefined }): string {
  return [
    `This space was moved to another machine, ${o.host}, where you run now. Its folder is ${o.at.path} here. It was ${o.folder} on the machine before: that copy is still there, but isn't used any more, so paths from before may need changing.`,
    ...(o.to ? [`Files attached to earlier messages were in ${o.from} and are in ${o.to} now.`] : []),
    ...(o.at.skipped.length ? [`Not copied, so install them again when you need them: ${some(o.at.skipped)}.`] : []),
    "Programs, logins, MCP servers and background processes of the machine before aren't here.",
  ].join("\n");
}

const some = (names: string[]) =>
  [...names.slice(0, 5), ...(names.length > 5 ? [`${names.length - 5} more`] : [])].join(", ");

/** What to tell about a move, with what's true of several of its spaces said once. */
class Points {
  private readonly about = new Map<string, Set<string>>();

  /** `spaces`: how many move. */
  constructor(private readonly spaces: number) {}

  /** `text` is a sentence, about `of` if it isn't about the whole move. */
  push(text: string, of?: Member) {
    const names = this.about.get(text) ?? new Set();
    if (of) names.add(of.space.name);
    this.about.set(text, names);
  }

  list(): string[] {
    return [...this.about].map(([text, names]) =>
      this.spaces > 1 && names.size ? `${text.replace(/\.$/, "")} (${[...names].join(", ")}).` : text,
    );
  }
}
