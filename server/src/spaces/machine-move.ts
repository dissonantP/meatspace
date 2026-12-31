import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { basename, join, normalize } from "node:path";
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
  type TaskView,
} from "@meatspace/shared";
import { z } from "zod";
import { allowsMode } from "../agents/cli/loosest";
import { type CommandPrefix, quote } from "../agents/host-exec";
import { type AgentManager, SessionPlace } from "../agents/manager";
import { hostOf, isMeatspaceHost, meatspaceHost, storedHost } from "../agents/off-machine";
import { projectName } from "../agents/transcripts";
import { JobFile } from "../job-file";
import { runThere } from "../machines/copy";
import { LEVEL_NAMES, type MachineLevels } from "../machines/levels";
import { siteMoveLines } from "../site/move-lines";
import { savedFor } from "../tasks/tasks";
import type { SpaceAgents } from "./agent";
import { foldersLeft, type SpaceFolders } from "./folders";
import { copyFolder, copyPart, copyRepo, localSource, type MoveSource, mostFor, remoteSource } from "./move-copy";
import { layout, overlap, ownRepo, type Place, under, worktreesLost } from "./move-layout";
import { type FolderLook, isIn, type Look, movedCwd } from "./move-source";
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
  /** What the other machine had from before where the move writes: renamed with the move's id at its end, and named back if it's undone. */
  aside: z.array(AbsolutePath).default([]),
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
    /** The release of its client, as that last said. */
    releaseOf(name: string): number | undefined;
    loosestMode(name: string): LoosestMode;
    on(event: "change", listener: (name: string) => void): unknown;
  };
  levels: Pick<MachineLevels, "ofMachine" | "isOwn">;
  /** The user's own way to run commands on the machine. */
  prefixOf: (host: string) => CommandPrefix | undefined;
  schedules: () => readonly (Pick<TaskView, "action" | "enabled" | "spaceId" | "machine"> & { running?: boolean })[];
  terminals: (spaceId: string) => Promise<readonly unknown[]>;
  /** Why no move may start now, if so. */
  notNow: () => string | undefined;
  dataDir: string;
  claudeDir: string;
  /** Meatspace's own folders and the agent CLIs': a folder one of them is in never goes anywhere. */
  ownFolders: readonly string[];
};

/** A space to move: its folder, if it has one, and its agent, if it has one. */
type Member = { space: Space; folder?: string | undefined; session?: AgentSession | undefined };
type Moved = { path: string; real: string; skipped: string[] } & Awaited<ReturnType<typeof copyFolder>>;
/** Where a folder of the machine the spaces leave really is. */
type RealOf = (folder: string) => string;

/** The first release of the client that can read what a move copies. */
const MOVES_SINCE = 12;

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
    "agents there can message any agent, and use Meatspace's API only for their own space and those under it. Other agents are told not to use it, run commands or change files for them.",
  full: "agents there can do everything an agent on Meatspace's machine can, including running commands there.",
};
const cliOf = (session: AgentSession) => session.cli ?? DEFAULT_AGENT_CLI;
const saying = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The machine's Claude folder (as its client was told), the free space where new folders go, and what the Claude folder has. */
const askThere = (root: string, claudeDir?: string) => `
set=$(sed -n 's/.*"CLAUDE_CONFIG_DIR" *: *"\\([^"]*\\)".*/\\1/p' "\${XDG_DATA_HOME:-$HOME/.local/share}/meatspace-client/service.json" 2>/dev/null | head -n 1)
claude=\${set:-\${CLAUDE_CONFIG_DIR:-$HOME/.claude}}${claudeDir ? `\nclaude=${quote(claudeDir)}` : ""}
printf '%s\\n' "$claude"
mkdir -p -- ${quote(root)} 2>/dev/null
df -Pk ${quote(root)} | awk 'NR == 2 { print $(NF - 2) }'
for name in CLAUDE.md skills; do if [ -e "$claude/$name" ]; then echo "$name"; fi; done`;

/**
 * Moves spaces from one machine to another: their folders and Claude chats are copied there, over the user's own SSH and
 * through Meatspace's machine, and their agents go on there under the same ids, so all that's kept about them (inbox,
 * log, tasks) still fits. Nothing on the machine they leave is changed, so a move that fails is undone by pointing the
 * spaces back.
 */
export class MachineMoves {
  private readonly jobs: JobFile<Job>;
  private readonly statuses: { spaces: string[]; status: NonNullable<MachineMoveStatus> }[] = [];
  private running?: { stop: AbortController; ended: Promise<void> } | undefined;
  private readonly releases: (() => void)[] = [];
  /** The removals of what undone moves made that are under way, by the move. */
  private readonly removing = new Map<string, Promise<void>>();
  /** The spaces the last look into moving each space said would move. */
  private readonly shown = new Map<string, Set<string>>();

  constructor(private readonly opts: MachineMovesOptions) {
    this.jobs = new JobFile(join(opts.dataDir, "moves.json"), Job);
    opts.machines.on("change", (host) => void this.tidy(host));
  }

  get isMoving() {
    return !!this.running;
  }

  /** Whether the space is being moved now. */
  isMovingSpace(spaceId: string): boolean {
    return this.statuses.some((s) => s.status.state === "moving" && s.spaces.includes(spaceId));
  }

  status(spaceId: string): MachineMoveStatus {
    this.opts.spaces.get(spaceId);
    return this.statuses.find((s) => s.spaces.includes(spaceId))?.status ?? null;
  }

  async check(spaceId: string, req: MachineMoveRequest): Promise<MachineMoveCheck> {
    const from = hostOf(this.opts.spaces.get(spaceId).settings);
    const realOf = await this.locate(from).catch((e) => {
      throw new BadSpaceChangeError(`${from} can't be read from: ${saying(e)}`);
    });
    const { check } = await this.look(spaceId, this.members(spaceId, req, realOf), req, realOf);
    this.shown.set(spaceId, new Set(check.spaces.map((s) => s.id)));
    return check;
  }

  /** Starts the move; `status` tells how it goes. */
  start(spaceId: string, req: MachineMoveRequest) {
    const { spaces, notNow } = this.opts;
    const why = this.running ? "another space is being moved: wait until that's done" : notNow();
    if (why) throw new BadSpaceChangeError(why);
    const from = hostOf(spaces.get(spaceId).settings);
    // Without waiting, so that nothing starts before they're held: another machine's links are followed in the move.
    const members = this.members(spaceId, req, this.asSeenHere(from));
    // One being handed to another Meatspace would take the move's hold with it.
    const held = members.flatMap((m) => spaces.held(m.space.id) ?? [])[0];
    if (held) throw new BadSpaceChangeError(held);
    if (from === req.host) throw new BadSpaceChangeError(`the space is on ${req.host} already`);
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

  /** The spaces that move: the space, its subspaces on the same machine, and those that share their files, as asked. */
  private members(spaceId: string, { subspaces, sharing }: MachineMoveRequest, realOf: RealOf): Member[] {
    const { spaces, agents } = this.opts;
    const root = spaces.get(spaceId);
    const below = subspaces ? this.below(spaceId) : [];
    const chosen = [root, ...below];
    return [...chosen, ...(sharing ? this.sharing(chosen, realOf) : [])].map((space) => ({
      space,
      folder: space.settings.folder?.path,
      session: agents.ofSpace(space.id),
    }));
  }

  private below(spaceId: string): Space[] {
    const { spaces } = this.opts;
    const from = hostOf(spaces.get(spaceId).settings);
    return [...spaces.subtree(spaceId)].flatMap((id) =>
      id !== spaceId && hostOf(spaces.get(id).settings) === from ? spaces.get(id) : [],
    );
  }

  /**
   * The other spaces on their machine whose folder is one of these spaces', inside one or around one, and so on from
   * theirs: moving only some of them would split files they share. Home never moves, so a folder of its around others
   * holds none of them back.
   */
  private sharing(these: readonly Space[], realOf: RealOf): Space[] {
    const from = hostOf(these[0]?.settings);
    const folderOf = (s: Space) => (s.settings.folder?.path ? realOf(s.settings.folder.path) : undefined);
    const used = these.flatMap((s) => folderOf(s) ?? []);
    let rest = this.opts.spaces.list().filter((s) => hostOf(s.settings) === from && !these.includes(s));
    const found: Space[] = [];
    for (let i = 0; i < used.length; i++) {
      const folder = used[i] as string;
      const shares = rest.filter((s) => {
        const other = folderOf(s);
        if (!other || !overlap(folder, other)) return false;
        return s.id !== HOME_SPACE_ID || isIn(other, folder);
      });
      rest = rest.filter((s) => !shares.includes(s));
      found.push(...shares);
      used.push(...shares.flatMap((s) => folderOf(s) ?? []));
    }
    return found;
  }

  /** As `locate`, without asking the machine: another one's folders are taken as they're named. */
  private asSeenHere(from: string): RealOf {
    return (folder) => {
      if (!isMeatspaceHost(from)) return folder;
      try {
        return this.opts.agents.resolveFolder(folder);
      } catch {
        return folder;
      }
    };
  }

  /**
   * Where the folders of the spaces on the machine really are, links followed, so that one inside another is seen
   * however it's named. A folder that isn't there is taken as it's named; fails if the machine can't be asked.
   */
  private async locate(from: string, signal?: AbortSignal): Promise<RealOf> {
    const { agents, spaces } = this.opts;
    if (isMeatspaceHost(from)) return this.asSeenHere(from);
    await agents.wakeHost(from)?.catch(() => undefined);
    const folders = spaces.list().flatMap((s) => (hostOf(s.settings) === from ? (s.settings.folder?.path ?? []) : []));
    const found = new Map<string, string>();
    if (folders.length && !this.cantRead(from)) {
      const script = `for f in ${folders.map(quote).join(" ")}; do (cd -- "$f" 2>/dev/null && pwd -P); printf '\\0'; done`;
      const said = await runThere(this.prefix(from), script, signal && { signal });
      const answers = said.split("\0").slice(0, -1);
      // Each goes by its place, so a cut off answer would give folders each other's.
      if (answers.length !== folders.length) throw new Error("its answer about the spaces' folders is incomplete");
      for (const [i, line] of answers.entries()) {
        const real = line.replace(/\n$/, "");
        // The machine's word: a path with `..` in it must not pass for one inside another.
        if (real.startsWith("/") && folders[i]) found.set(folders[i], normalize(real));
      }
    }
    return (folder) => found.get(folder) ?? folder;
  }

  /** What stands in the way of reading from the machine, if anything does. */
  private cantRead(from: string): string | undefined {
    const { machines, prefixOf } = this.opts;
    if (isMeatspaceHost(from)) return undefined;
    if (!prefixOf(from) || !machines.connected(from)) return `${from} isn't connected through Meatspace's client.`;
    if ((machines.releaseOf(from) ?? 0) < MOVES_SINCE)
      return `The Meatspace client on ${from} is too old to move from: update it in Admin\u00a0›\u00a0Ephemeral environments.`;
    return undefined;
  }

  private source(from: string, staging: string, signal?: AbortSignal): MoveSource {
    if (!isMeatspaceHost(from)) return remoteSource(this.prefix(from), signal);
    const { claudeDir, dataDir, ownFolders, agents } = this.opts;
    return localSource({
      claudeDir,
      attachments: join(dataDir, "attachments"),
      ownFolders,
      resolveFolder: (path) => agents.resolveFolder(path),
      staging,
    });
  }

  /** What the move would do, and what it needs to know of the two machines. */
  private async look(
    spaceId: string,
    members: Member[],
    { host, subspaces: withBelow }: MachineMoveRequest,
    realOf: RealOf,
    signal?: AbortSignal,
  ): Promise<{
    check: MachineMoveCheck;
    places: ReadonlyMap<string, Place>;
    claudeThere?: string | undefined;
    found?: Look | undefined;
  }> {
    const { spaces, agents, machines, schedules } = this.opts;
    // Both are read from, so one that was let go is woken; one that doesn't wake is said as offline, below.
    const ends = [hostOf(spaces.get(spaceId).settings), host];
    await Promise.all(ends.map((end) => agents.wakeHost(end)?.catch(() => undefined)));
    const blockers = new Points(members.length);
    const warnings = new Points(members.length);
    const moving = members.map((m) => m.space);
    const root = spaces.get(spaceId);
    const from = hostOf(root.settings);
    // Said before all else.
    if (!isMeatspaceHost(from))
      warnings.push(
        `Only move it if you trust ${from}. What's in its folder can run programs on ${host} (agent settings, Site commands).`,
      );
    let files = 0;
    let bytes = 0;
    const left = this.sharing(moving, realOf).map((s) => s.name);
    const below = this.below(spaceId);
    const check = () => ({
      spaces: moving.map(({ id, name }) => ({ id, name })),
      subspaces: below.map(({ id, name }) => ({ id, name })),
      sharing: this.sharing([root, ...(withBelow ? below : [])], realOf).map((s) => s.name),
      files,
      bytes,
      blockers: blockers.list(),
      warnings: warnings.list(),
    });

    if (from === host) blockers.push(`It's on ${host} already.`);
    const unreadable = this.cantRead(from);
    if (unreadable) blockers.push(unreadable);
    if (moving.some((s) => s.id === HOME_SPACE_ID))
      blockers.push(`${spaces.get(HOME_SPACE_ID).name} is the main machine's own space, so it can't move to another.`);
    if (left.length)
      blockers.push(
        `${left.join(", ")} ${left.length > 1 ? "share" : "shares"} these files: move ${left.length > 1 ? "them" : "it"} along too.`,
      );
    for (const m of members) {
      const busy = this.busy(m);
      if (busy) blockers.push(busy, m);
      const commands = schedules().filter((t) => t.spaceId === m.space.id && t.action.kind === "process");
      if (commands.some((t) => t.running)) blockers.push("A scheduled command of its is running.", m);
      /** One on Meatspace's machine that names its folder goes on there wherever the space is. */
      const stays = (t: (typeof commands)[number]) =>
        t.action.kind === "process" && !!t.action.cwd && isMeatspaceHost(savedFor(t));
      if (commands.some((t) => t.enabled && !stays(t) && savedFor(t) !== host))
        warnings.push(
          `Its scheduled commands don't run on ${host} until you open each and choose to run it there. Check the paths they name.`,
          m,
        );
      if (!isMeatspaceHost(host) && commands.some((t) => t.enabled && stays(t)))
        warnings.push(
          `Its scheduled commands that name a folder keep running on ${meatspaceHost()}, in that folder.`,
          m,
        );
      // Its host was switched in its settings without a restart: that chat is somewhere else.
      const at = m.session && hostOf(m.session);
      if (at && at !== from) blockers.push(`Its agent still runs on ${at}. Restart the agent first.`, m);
      try {
        m.folder = this.opts.folders.pathOf(m.space.id);
        if (m.folder && isMeatspaceHost(from)) m.folder = agents.resolveFolder(m.folder);
        // One that was handed over without its conversation starts anew wherever it goes.
        if (m.session && !agents.isLost(m.session.id) && !(m.folder && isIn(m.session.cwd, m.folder)))
          warnings.push(
            `Its agent works in ${m.session.cwd}, which isn't its folder: what's there doesn't go along.`,
            m,
          );
      } catch (e) {
        blockers.push(`Its folder can't be used: ${saying(e)}.`, m);
      }
      if (m.session && !m.folder && !isMeatspaceHost(from))
        blockers.push(`It has no folder on ${from} yet. Restart the agent first.`, m);
      const had = m.space.settings.folders?.[host]?.path;
      if (had)
        warnings.push(
          `The folder it had on ${host} before isn't updated or used: ${had}. The files on ${from} go into a new folder.`,
          m,
        );
    }

    let found: Look | undefined;
    if (!unreadable)
      try {
        found = await this.source(from, this.stagingFor("check"), signal).look({
          folders: [...new Set(members.flatMap((m) => m.folder ?? []))],
          sessions: members.flatMap((m) => (m.session && cliOf(m.session) === "claude" ? m.session.id : [])),
          spaces: moving.map((s) => s.id),
        });
      } catch (e) {
        blockers.push(`${from} can't be read from: ${saying(e)}.`);
      }
    const folders = new Map(members.flatMap((m) => (m.folder ? [[m.folder, m] as const] : [])));
    const places = layout([...folders.keys()], realOf);
    for (const [folder, m] of found ? folders : []) {
      const of = found?.folders[folder];
      if (!of || "error" in of) {
        blockers.push(`Its folder can't be copied: ${of ? of.error : "it can't be read"}.`, m);
        continue;
      }
      const place = places.get(folder) as Place;
      // One inside another, or that under another name, goes along with it and is counted there.
      if (place.outer !== folder) bytes += this.tellInside(found as Look, place, of, m, warnings, blockers);
      else {
        files += of.files;
        bytes += of.bytes;
        this.tell(of, m, warnings, blockers, worktreesLost(found as Look, folder, places));
      }
    }
    const home = spaces.get(HOME_SPACE_ID).settings;
    const around = home.folder?.path && hostOf(home) === from ? realOf(home.folder.path) : undefined;
    if (around && !moving.some((s) => s.id === HOME_SPACE_ID))
      for (const [folder, m] of folders)
        if (realOf(folder) !== around && isIn(realOf(folder), around))
          warnings.push(
            `It's inside ${spaces.get(HOME_SPACE_ID).name}'s folder, which stays on ${from}: the two aren't one folder any more.`,
            m,
          );
    for (const { bytes: attached } of Object.values(found?.attachments ?? {})) bytes += attached;

    const prefix = this.prefixTo(host);
    let claudeThere: string | undefined;
    if (!prefix || !(isMeatspaceHost(host) || machines.connected(host)))
      blockers.push(`${host} isn't connected through Meatspace's client.`);
    else if (from !== host)
      try {
        const clis = new Set(members.flatMap(({ session }) => (session ? cliOf(session) : [])));
        for (const cli of clis) await agents.reach(host, cli);
        const { work, root: newFolders } = this.opts.folders.maker(host);
        const claudeHere = isMeatspaceHost(host) ? this.opts.claudeDir : undefined;
        const [claude = "", free = "", ...has] = (
          await runThere(prefix, askThere(newFolders(), claudeHere), signal && { signal })
        ).split("\n");
        claudeThere = AbsolutePath.parse(claude);
        const needed = bytes * 1.05;
        if (Number(free) * 1024 < needed)
          blockers.push(
            `There isn't enough room on ${host}: ${formatBytes(Number(free) * 1024)} free, ${formatBytes(needed)} needed.`,
          );
        const missing = (found?.has ?? []).filter((name) => !has.includes(name));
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
      if (settings.siteFolder) {
        if (!isMeatspaceHost(host) && !agents.hostInfo().find((h) => h.name === host)?.sitesAddress)
          warnings.push(
            `Its Site can't be opened until ${host} has an address for Sites in Admin\u00a0›\u00a0Ephemeral environments.`,
            m,
          );
        const files = this.opts.folders.files(m.space.id);
        for (const line of files ? await siteMoveLines(files, settings.siteFolder, host) : []) warnings.push(line, m);
        if (!isMeatspaceHost(from))
          warnings.push(`What its Site's handlers on ${from} still have to send is dropped.`, m);
      }
      const open = (await this.opts.terminals(m.space.id).catch(() => [])).length;
      if (open)
        warnings.push(`${open === 1 ? "Its open terminal stays" : `Its ${open} open terminals stay`} on ${from}.`, m);
    }
    const staying = this.below(spaceId).filter((s) => !moving.includes(s)).length;
    if (staying) warnings.push(`${staying === 1 ? "Its subspace stays" : `Its ${staying} subspaces stay`} on ${from}.`);
    if (isMeatspaceHost(host))
      warnings.push(`${host} runs Meatspace, so its agent will be able to do everything there.`);
    else {
      const level = this.opts.levels.ofMachine(host);
      warnings.push(
        `${host} is set to ${LEVEL_NAMES[level]}: ${LEVEL_MEANS[level]} You can change it in Admin\u00a0›\u00a0Ephemeral environments.`,
      );
    }
    for (const m of members)
      if (this.opts.levels.isOwn({ host: from, spaceId: m.space.id }))
        warnings.push(`Its own permission level doesn't go along: it has ${host}'s.`, m);
    if (!isMeatspaceHost(from))
      warnings.push(
        "Left behind: git hooks, links out of the folder, and git settings other than remotes and branches.",
      );
    warnings.push(`Programs, logins, MCP servers and hooks set up on ${from} don't come along.`);
    return { check: check(), places, claudeThere, found };
  }

  /** What's to be said of one folder that's to be copied; `lost`: its worktrees that arrive without a repo. */
  private tell(found: FolderLook, m: Member, warnings: Points, blockers: Points, lost: string[]) {
    if (found.blocker) blockers.push(found.blocker, m);
    if (found.warning) warnings.push(found.warning, m);
    for (const name of new Set(found.skipped.map((path) => basename(path))))
      warnings.push(`${name} has to be installed again there.`, m);
    if (lost.length) warnings.push(`These worktrees in its folder lose their git repo there: ${some(lost)}.`, m);
  }

  /** What's to be said of a folder that goes along with another; returns how much it adds to what's copied. */
  private tellInside(found: Look, place: Place, inner: FolderLook, m: Member, warnings: Points, blockers: Points) {
    const outer = found.folders[place.outer];
    if (!outer || "error" in outer) return 0;
    const left = outer.skipped.find((path) => isIn(place.sub, path));
    if (left !== undefined) blockers.push(`Its folder is in ${left}, which isn't copied.`, m);
    // A repo that comes along whole, a submodule's too, has nothing in its way.
    if (inner.blocker && outer.gitFiles.includes(join(place.sub, ".git"))) blockers.push(inner.blocker, m);
    if (!ownRepo(outer, place.sub, inner)) return 0;
    if (inner.warning) warnings.push(inner.warning, m);
    return inner.bytes;
  }

  /** Makes the folder of a space on Meatspace's machine that has an agent but none yet. */
  private giveFolder(member: Member) {
    const { agents, folders, spaces } = this.opts;
    if (!member.session || member.folder) return;
    member.folder = agents.resolveFolder(folders.ensure(member.space.id));
    member.space = spaces.get(member.space.id);
  }

  /** Puts the space's agent to sleep, unless it got busy since it was looked at. */
  private async stopForMove(member: Member) {
    const { agents } = this.opts;
    const { session } = member;
    if (!session) return;
    const busy = this.busy(member);
    if (busy) throw new Error(busy);
    await agents.sleepNow(session.id);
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

  private stagingFor(id: string) {
    return join(this.opts.dataDir, "moves", id);
  }

  private async move(root: string, named: Member[], req: MachineMoveRequest, signal: AbortSignal) {
    const { agents, spaces } = this.opts;
    const { host } = req;
    const from = hostOf(spaces.get(root).settings);
    let members = named;
    let ids = members.map((m) => m.space.id);
    const progress = { state: "moving" as const, host, step: "checking" as const, bytes: 0, total: 0 };
    this.say(ids, progress);
    // Before it's looked at: nothing may start meanwhile.
    const releases = [agents.holdForMove(ids, host)];
    let job: Job = { id: randomUUID(), root, host, phase: "copying", made: [], aside: [], spaces: [] };
    const staging = this.stagingFor(job.id);
    let ending: MachineMoveStatus = null;
    try {
      const realOf = await this.locate(from, signal);
      // Another machine's links are only known now, and can make more spaces share files.
      if (!isMeatspaceHost(from)) {
        members = this.members(root, req, realOf);
        // The machine's word mustn't move more than the user was shown.
        const more = members.find((m) => !ids.includes(m.space.id) && !this.shown.get(root)?.has(m.space.id));
        if (more) throw new Error(`${more.space.name} would move too: check again`);
        ids = members.map((m) => m.space.id);
        releases.push(agents.holdForMove(ids, host));
        this.say(ids, progress);
      }
      // Before it's looked at: a space with an agent has a folder to copy from then on.
      if (isMeatspaceHost(from)) for (const member of members) this.giveFolder(member);
      const { check, places, claudeThere, found } = await this.look(root, members, req, realOf, signal);
      if (check.blockers.length || !claudeThere || !found) throw new Error(check.blockers.join(" "));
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
      const copying: Copying = {
        source: this.source(from, staging, signal),
        found,
        host,
        signal,
        made: (path) => save({ made: [...job.made, path] }),
        setAside: (paths) => this.setAside(job, paths, save, signal),
      };
      const moved = await this.copyFolders(members, places, copying, (n) => {
        bytes += n;
        step("files");
      });
      step("chat");
      const attached = await this.copyChats(members, moved, claudeThere, copying);
      // Each may have changed since it was copied.
      for (const { mustBeAsCopied } of moved.values()) await mustBeAsCopied();
      signal.throwIfAborted();
      this.mustBeAsBefore(members, from, realOf);
      step("starting");
      save({ phase: "switching", spaces: members.map((m) => this.snapshot(m)) });
      await this.switchOver(members, host, { moved, places }, attached, new Set(found.chats), signal);
      save({ phase: "switched" });
      await this.finish(job);
      for (const id of asleep) if (agents.get(id)) await agents.sleepNow(id).catch(() => undefined);
      ending = {
        state: "done",
        host,
        copies: [...moved.keys()].filter((folder) => places.get(folder)?.outer === folder),
      };
    } catch (e) {
      console.error(`moving a space to ${host}:`, e);
      ending = { state: "failed", host, error: saying(signal.aborted ? signal.reason : e) };
      if (this.jobs.has(job.id) && job.phase !== "switched") await this.undo(job);
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      for (const release of releases) release();
      // Last: once it's said, another can start.
      this.running = undefined;
      if (ending) this.say(ids, ending);
    }
  }

  /**
   * Copies each folder to a new one on the other machine, once: one inside another goes with that, and is at the same
   * place in the copy. Says where each is, by its path on the machine left.
   */
  private async copyFolders(
    members: Member[],
    places: ReadonlyMap<string, Place>,
    { source, found, host, signal, made }: Copying,
    onBytes: (bytes: number) => void,
  ): Promise<Map<string, Moved>> {
    const prefix = this.prefix(host);
    const { makeFolder } = this.opts.folders.maker(host);
    const realThere = async (path: string) =>
      AbsolutePath.parse(await runThere(prefix, `cd -- ${quote(path)} && pwd -P`, { signal }));
    const moved = new Map<string, Moved>();
    for (const { space, folder } of members) {
      const look = folder ? found.folders[folder] : undefined;
      if (!folder || !look || "error" in look || places.get(folder)?.outer !== folder || moved.has(folder)) continue;
      const path = AbsolutePath.parse(await makeFolder(space.name));
      made(path);
      // Claude Code goes by where it really is.
      const real = await realThere(path);
      const copied = await copyFolder(source, folder, prefix, real, { look, signal, onBytes });
      moved.set(folder, { path, real, skipped: look.skipped, ...copied });
    }
    // Once all outer ones are there.
    for (const [folder, place] of places) {
      const outer = moved.get(place.outer);
      const look = found.folders[folder];
      if (place.outer === folder || !outer || !look || "error" in look) continue;
      // The same one under another name.
      if (!place.sub) {
        moved.set(folder, outer);
        continue;
      }
      const path = join(outer.path, place.sub);
      const real = join(outer.real, place.sub);
      if ((await realThere(path)) !== real) throw new Error(`${folder} didn't arrive inside ${place.outer}`);
      let repo = { left: [] as string[], mustBeAsCopied: async () => {} };
      const outerLook = found.folders[place.outer] as FolderLook;
      if (ownRepo(outerLook, place.sub, look)) {
        repo = await copyRepo(source, folder, prefix, real, { look, signal, onBytes });
        // Its `.git` file was left behind as it is, and it has a repo instead.
        outer.left = outer.left.filter((left) => left !== join(place.sub, ".git"));
      }
      const skipped = under(outer.skipped, place.sub);
      const left = [...under(outer.left, place.sub), ...repo.left];
      moved.set(folder, { path, real, skipped, left, mustBeAsCopied: repo.mustBeAsCopied });
    }
    return moved;
  }

  /** Copies the attachments, and the transcripts and notes Claude Code keeps. Returns where each space's attachments went. */
  private async copyChats(
    members: Member[],
    moved: ReadonlyMap<string, Moved>,
    claudeThere: string,
    { source, found, host, signal, made, setAside }: Copying,
  ): Promise<Map<string, string>> {
    const prefix = this.prefix(host);
    const attached = new Map<string, string>();
    for (const { space } of members) {
      const has = found.attachments[space.id];
      if (!has) continue;
      const to = AbsolutePath.parse(await this.attachmentsOn(host, space.id));
      await setAside([to]);
      made(to);
      await copyPart(source, { kind: "attachments", space: space.id }, prefix, {
        to,
        most: mostFor(has),
        links: false,
        signal,
      });
      attached.set(space.id, to);
    }
    const projects = join(claudeThere, "projects");
    const chatted = members.filter((m) => m.session && found.chats.includes(m.session.id));
    for (const [folder, { real }] of moved) {
      const sessions = chatted
        .filter((m) => m.folder === folder)
        .flatMap(({ session }) => (session ? { id: session.id, cwd: session.cwd } : []));
      const look = found.folders[folder];
      const memory = look && !("error" in look) && look.memory;
      if (!sessions.length && !memory) continue;
      const wanted = [
        ...(memory ? [`${projectName(real)}/memory`] : []),
        ...sessions.flatMap(({ id, cwd }) => {
          const at = `${projectName(movedCwd(folder, real, cwd))}/${id}`;
          return [at, `${at}.jsonl`];
        }),
      ];
      const names = [...new Set(wanted.map((path) => path.split("/")[0] as string))];
      for (const name of names) await this.making(host, join(projects, name), { made, signal });
      await copyPart(
        source,
        { kind: "chat", folder, to: real, sessions },
        prefix,
        // Claude Code's notes and transcripts are small beside this, whatever the folder is.
        {
          to: projects,
          most: { bytes: 2 * 1024 ** 3, entries: 100_000 },
          accept: (path) => names.includes(path) || wanted.some((w) => isIn(path, w)),
          links: false,
          signal,
        },
      );
      // An older one of the same session, from when the space was here before, mustn't be taken for this one.
      for (const { id, cwd } of sessions) {
        const fresh = join(projects, projectName(movedCwd(folder, real, cwd)), `${id}.jsonl`);
        const found = await runThere(
          prefix,
          `for f in ${quote(projects)}/*/${quote(`${id}.jsonl`)}; do if [ -e "$f" ]; then printf '%s\\n' "$f"; fi; done`,
          { signal },
        );
        await setAside(found.split("\n").filter((f) => f && f !== fresh));
      }
    }
    return attached;
  }

  /** Renames what's at `paths` on the other machine out of the way, noted first so that an undone move names it back. */
  private async setAside(job: Job, paths: string[], save: (change: Partial<Job>) => void, signal: AbortSignal) {
    if (!paths.length) return;
    const wanted = paths.map((p) => AbsolutePath.parse(p));
    save({ aside: [...job.aside, ...wanted] });
    const script = wanted
      .map((p) => `if [ -e ${quote(p)} ]; then mv -- ${quote(p)} ${quote(asideName(p, job.id))} || exit; fi`)
      .join("\n");
    await runThere(this.prefix(job.host), script, { signal });
  }

  private async attachmentsOn(host: string, spaceId: string): Promise<string> {
    if (isMeatspaceHost(host)) return join(this.opts.dataDir, "attachments", spaceId);
    return this.opts.folders.maker(host).work.attachmentsDir(spaceId);
  }

  /** The user can change or delete a space while it's copied. */
  private mustBeAsBefore(members: Member[], from: string, realOf: RealOf) {
    const { spaces, agents } = this.opts;
    for (const { space, session } of members) {
      const now = spaces.has(space.id) ? spaces.get(space.id) : undefined;
      const same =
        now &&
        hostOf(now.settings) === from &&
        now.settings.folder?.path === space.settings.folder?.path &&
        agents.ofSpace(space.id)?.id === session?.id;
      if (!same) throw new Error(`${space.name} was changed during the move`);
    }
    const [joined] = this.sharing(
      members.map((m) => spaces.get(m.space.id)),
      realOf,
    );
    if (joined) throw new Error(`${joined.name} started sharing these files during the move`);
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
    { moved, places }: { moved: ReadonlyMap<string, Moved>; places: ReadonlyMap<string, Place> },
    attached: ReadonlyMap<string, string>,
    chats: ReadonlySet<string>,
    signal: AbortSignal,
  ) {
    const { spaces, spaceAgents, agents } = this.opts;
    const starts: (() => Promise<unknown>)[] = [];
    for (const { space, folder, session } of members) {
      const { settings } = spaces.get(space.id);
      const at = folder ? moved.get(folder) : undefined;
      // One Meatspace didn't make there on its own, one that's a part of another, or one whose branch isn't in a repo of
      // ours there, isn't ours to delete.
      const was = settings.folder?.kind;
      const inside = !!folder && !!places.get(folder)?.sub;
      const kind = !inside && (was === "auto" || was === "new-repo") ? was : "existing";
      const { permissionMode } = settings;
      spaces.change(space.id, {
        settings: {
          host,
          folders: foldersLeft(settings),
          folder: at ? { kind, path: at.path } : { kind: "auto" },
          ...(permissionMode && { permissionMode: this.modeOn(host, permissionMode) }),
        },
      });
      if (!session) continue;
      // Else it would be left where it was, while its space says it's here.
      if (!at || !folder) throw new Error(`${space.name}'s folder wasn't copied`);
      const to = attached.get(space.id);
      const note = noteFor({ host, folder, at, from: hostOf(settings), attached: to });
      if (!chats.has(session.id) || agents.isLost(session.id)) {
        starts.push(() => spaceAgents.createForMove(space.id, note, session.id));
        continue;
      }
      const place = agents.placeOf(session.id);
      agents.setPlace(session.id, {
        ...place,
        host: storedHost(host).host,
        cwd: movedCwd(folder, at.path, session.cwd),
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
    if (job.made.length || job.aside.length) this.jobs.put({ ...job, phase: "undone", spaces: [] });
    else this.jobs.remove(job.id);
    void this.tidy(job.host);
  }

  /**
   * Removes what undone moves made on the machine and names back what they set aside, now if it can be reached, else
   * when it next can.
   */
  private async tidy(host: string) {
    const prefix = this.prefixTo(host);
    if (!prefix || !(isMeatspaceHost(host) || this.opts.machines.connected(host))) return;
    await Promise.all(
      this.leftOn(host).map(({ id, made: all, aside }) => {
        // A space started there since has its attachments where the move had put them.
        const made = all.filter((path) => !this.isOn(host, basename(path)));
        const script = [
          ...(made.length ? [`rm -rf -- ${made.map(quote).join(" ")} || exit`] : []),
          ...aside.map((p) => {
            const kept = quote(asideName(p, id));
            return `if [ -e ${kept} ] && [ ! -e ${quote(p)} ]; then mv -- ${kept} ${quote(p)} || exit; fi`;
          }),
        ].join("\n");
        const removing =
          this.removing.get(id) ??
          (script ? runThere(prefix, script) : Promise.resolve())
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

  /** The way to run commands on the machine the files go to; Meatspace's own is at hand. */
  private prefixTo(host: string): CommandPrefix | undefined {
    return isMeatspaceHost(host) ? ["env"] : this.opts.prefixOf(host);
  }

  private prefix(host: string): CommandPrefix {
    const prefix = this.prefixTo(host);
    if (!prefix) throw new Error(`${host} isn't one of your machines any more`);
    return prefix;
  }
}

type Copying = {
  source: MoveSource;
  /** What the machine the spaces leave has. */
  found: Look;
  host: string;
  signal: AbortSignal;
  made: (path: string) => void;
  setAside: (paths: string[]) => Promise<void>;
};

const asideName = (path: string, job: string) => `${path}.before-move-${job}`;

/** What the agent is told with the first message it gets there. */
function noteFor(o: { host: string; folder: string; at: Moved; from: string; attached?: string | undefined }): string {
  return [
    `This space was moved from the machine ${o.from} to ${o.host}, where you run now. Its folder is ${o.at.path} here. It was ${o.folder} on ${o.from}: that copy is still there, but isn't used any more, so paths from before may need changing.`,
    ...(o.attached ? [`Files attached to earlier messages are in ${o.attached} now.`] : []),
    ...(o.at.skipped.length ? [`Not copied, so install them again when you need them: ${some(o.at.skipped)}.`] : []),
    ...(o.at.left.length ? [`Left behind, as they could have run programs here: ${some(o.at.left)}.`] : []),
    `Programs, logins, MCP servers and background processes of ${o.from} aren't here.`,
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
    return [...this.about].map(([text, names]) => {
      if (this.spaces === 1 || !names.size) return text;
      const whose = [...names].join(", ");
      // After several sentences the names would seem to belong to the last.
      return text.includes(". ") ? `${whose}: ${text}` : `${text.replace(/\.$/, "")} (${whose}).`;
    });
  }
}
