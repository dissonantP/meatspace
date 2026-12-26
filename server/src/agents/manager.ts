import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as acp from "@agentclientprotocol/sdk";
import {
  type ActivityEvent,
  AGENT_CLIS,
  type AgentCliId,
  type AgentSession,
  commandOf,
  effortOf,
  type FolderListing,
  type HostInfo,
  LOCAL_HOST,
  modelOf,
  type QuestionAnswer,
  type SessionState,
  type SkillOverrides,
} from "@meatspace/shared";
import type { RecordActivity } from "../activity/log";
import type { Following } from "../flows/context";
import type { HostWork } from "../hosts/work";
import type { MachineRecords } from "../machines/work-api";
import type { RoleStore } from "../roles/store";
import { activityOf } from "./activity";
import {
  type BackgroundTask,
  backgroundAgentOf,
  backgroundSubagentOf,
  endedAmong,
  endedSubagentIds,
  endedTaskIds,
  finishedSubagents,
  SUBAGENT_TASK_TYPE,
} from "./async-tasks";
import { saveAttachment } from "./attachments";
import { claudeCli } from "./cli/claude";
import { type AgentCli, CONTEXT_MARK } from "./cli/cli";
import { chatFromLog, hiddenFromLog, interruptsFromLog, lastTurnFromLog, timedChatFromLog } from "./history";
import { HostError } from "./host-exec";
import { type Host, localHost } from "./hosts";
import { isLimitMessage, limitError, notBeforeFor } from "./limit";
import { DEFAULT_MODE } from "./modes";
import { isRemote, RateLimit } from "./off-machine";
import { type AgentProcess, spawnAgent } from "./process";
import { FolderError, type Registry, type SessionRecord } from "./registry";
import {
  type AgentCommand,
  type AgentExit,
  type ExitStatus,
  Runtime,
  type ServedTools,
  type SessionRole,
  type ToolsHandler,
} from "./runtime";
import { LiveSession, type TurnEnd } from "./session";
import { withFreshModels } from "./shared-models";
import { copyTranscript } from "./transcripts";

/** A request the session can't take in its current state, e.g. a prompt while a turn is running. */
export class ConflictError extends Error {}
export class NotFoundError extends Error {}
export { HostError };
/**
 * The session's agent CLI isn't logged in (its login expired): it takes nothing until a login on
 * its host, so, as with an unreachable host, messages wait in its inbox.
 */
export class LoginRequiredError extends HostError {}
/** Whether the agent refused because its CLI isn't logged in (ACP's auth_required). */
const isAuthRequired = (e: unknown) => e instanceof acp.RequestError && e.code === acp.RequestError.authRequired().code;
/** Whether the agent has no such session: it never wrote a transcript to load (see explainRequestError). */
export const isSessionGone = (e: unknown) =>
  e instanceof Error &&
  e.cause instanceof acp.RequestError &&
  e.cause.code === acp.RequestError.resourceNotFound().code;
/**
 * Whether a prompt failed because the session's own CLI process died (killed when memory ran out, say) while the adapter
 * it runs under goes on: the adapter says so to the turn that was running, and knows no such session from then on. Or,
 * if it can't tell that the process died, it keeps the session but says to every prompt that it has ended.
 */
const isCliGone = (e: Error) =>
  (e instanceof acp.RequestError && e.code === acp.RequestError.resourceNotFound().code) ||
  /process exited unexpectedly|session has ended/.test(e.message);
/** A permission mode the session doesn't offer, or that the agent refused. */
/** A permission mode or model the agent doesn't offer, or refused. */
export class SessionOptionError extends Error {}

/** Where a session goes when it can't get the mode it should start in: the agent asks first. */
const SAFE_MODE = "default";

const AUTONOMOUS_GRACE_MS = 60_000;
/** Claude Code's session ids. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The updates that show a model turn at work; housekeeping (usage, commands, the notice's own text) doesn't. */
const WORK_UPDATES: ReadonlySet<string> = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
]);

export type AgentManagerOptions = {
  registry: Registry;
  /** Where sessions started from a role find it. */
  roles: RoleStore;
  /** On this machine, working folders must be at or under one of these. */
  roots: readonly string[];
  /** Starts the agent process on this machine (Claude Code's adapter). */
  command: AgentCommand;
  /** Codex on this machine: its adapter and how to speak to it (see ./cli). Left out, no session runs on it. */
  codex?: { cli: AgentCli; command: AgentCommand };
  /** The CLI new spaces on a host start on, which is the one tried first to reach it; Claude if left out. */
  defaultCli?: (host: string) => AgentCliId;
  /** What a CLI without our hooks is given with a prompt instead (see ../chain/context.ts). */
  context?: {
    /** The news and workflow instructions that go with `prompt`. */
    prompt(sessionId: string, prompt: string): string | undefined;
    /** What it's told again after a compaction. */
    compacted(sessionId: string): string | undefined;
  };
  /** Other hosts agents can run on, by name (see ./hosts.ts). */
  hosts?: Readonly<Record<string, Host>>;
  /** Where everything the sessions do is recorded (the activity log). */
  record: RecordActivity;
  /** A session's logged activity, to show its chat while it's asleep (see ./history.ts). Empty if left out. */
  history?: (sessionId: string) => readonly ActivityEvent[];
  /** The clock idle time is measured by, in ms; tests pass a fake one. */
  now?: () => number;
  /** The text of a session's Claude transcript ("" if none): the complete record of which background work ended, read when a turn ends. */
  transcript?: (sessionId: string) => string;
  /** How long a turn Claude Code started may show no work before it counts as a bare notice and ends (default 60 s). */
  autonomousGraceMs?: number;
  /** Whether a turn the usage limit cuts off is marked, to be resumed after the reset (see ./limit.ts). */
  resumeAfterLimit?: () => boolean;
  /** The MCP tools each session on `host` gets, acting as the session `sessionId()` names (see ../chain/tools.ts). None if left out. */
  tools?: (sessionId: () => string, host: string) => ToolsHandler;
  /** What goes on top of a prompt to the session (see ../chain/briefings.ts). None if left out. */
  brief?: (sessionId: string, opts?: { plain?: boolean }) => Promise<Briefing | undefined>;
  /** Whether briefings are written ahead on their own, as changes land (default: yes). Tests that count summaries turn it off. */
  briefAhead?: boolean;
  /** The skill visibility every session starts or loads with, read at each start (see sessionMeta). None if left out. */
  skillOverrides?: () => SkillOverrides;
  /** The names of the user's workflows: `/name` runs one on this machine's sessions, like a command. */
  workflowNames?: () => string[];
  /** Folders on this machine the agents may read without asking, beyond their working folder (the attachments). */
  readableDirs?: readonly string[];
  /**
   * The working folder on this machine of the space a session belongs to, so a session follows its space when the folder
   * is changed (its transcript goes with it). None if left out.
   */
  spaceFolder?: (spaceId: string) => string | undefined;
  /** Claude Code's `projects` folder, where transcripts are: needed to follow a space's folder. */
  projectsDir?: string;
};

/**
 * Text to put on top of a prompt, if any, and what to do once the prompt is taken (it isn't
 * called if the prompt is refused).
 */
export type Briefing = { text?: string; accept(): void };

/**
 * What happens to sessions, for the chain of command (inboxes and automatic reports). `ready`: a
 * session was created or loaded and is idle. `turn_end` follows every `turn_start`, unless the
 * session crashes first (`crashed`, with whether a turn was running); it says whether the turn's
 * prompt came from the user (`fromUser`), and whether the turn is news for the user (`update`: the user's, or an agent's work worth seeing). `waiting`: it asked the user something. `host_up`: a
 * host's sessions can take messages again (its agent process started, or its agent CLI's login is back).
 */
export type AgentEvent =
  | { type: "ready"; id: string }
  | { type: "host_up"; host: string }
  /** Its agent CLI's login expired; a `host_up` for its host follows the login. */
  | { type: "login_required"; id: string }
  /** `asks`: the messages of the user's it's about, by their asks' ids; without them, it goes on with what the last one was about. */
  | { type: "turn_start"; id: string; asks?: string[] }
  /** Something went into the turn that's running, about `asks`. */
  | { type: "steered"; id: string; asks: string[] }
  /** `quiet`: it ended on a reply flagged as not worth showing. */
  | ({ type: "turn_end"; id: string; stopReason: string; fromUser: boolean; update: boolean } & TurnEnd)
  /**
   * The user wrote to it, or answered its question: `text` as they did. `waiting`: the message only waits for it so
   * far, and there's another event once it's delivered. `ask`: the message's id, which goes on to what its turn hands on
   * (see server/src/requests); an answer has none.
   */
  | { type: "user_message"; id: string; text: string; ask?: string; waiting?: true }
  /** The agent asked the user something: a permission request (its tool call's title) or a question. */
  | { type: "waiting"; id: string; text: string }
  | { type: "crashed"; id: string; reason: string; running: boolean; gone?: true }
  /** Its machine restarted, and its agent with it: it's loaded again by the next prompt, like after a restart of this server. */
  | { type: "cut_off"; id: string }
  /** The user ended it: it's gone from the registry; `session` is how it was. */
  /** `replacedBy`: a new session took over from it (a space's new conversation), with its inbox and followers. */
  | { type: "ended"; id: string; session: AgentSession; replacedBy?: string };

/**
 * Agent sessions: the registry of known ones, the loaded ones, and the agent processes that host
 * them, one shared process per host. Nothing starts until a session is created or opened there,
 * or until `checkHosts` tries the host; then its process stays up.
 */
export class AgentManager {
  /** Each agent process while it's starting or running, by runtimeKey. */
  private readonly runtimes = new Map<string, Promise<Runtime>>();
  /** Why each agent process last failed to start, until it does start, by runtimeKey. */
  private readonly startErrors = new Map<string, string>();
  /** The agent processes that have started and not exited since, by runtimeKey. */
  private readonly up = new Set<string>();
  /** Why each host whose client isn't connected can't be reached, which goes for every CLI there. */
  private readonly clientGone = new Map<string, string>();
  /** Stops each agent process that is still starting, by the same key as `runtimes`. */
  private readonly starts = new Map<string, AbortController>();
  private readonly hosts: Map<string, Host>;
  private closed = false;
  /** Loaded sessions (and ones loading), by id, each with the process that hosts it. */
  private readonly live = new Map<string, Loaded>();
  private readonly loading = new Map<string, Promise<LiveSession>>();
  /** Why and when sessions died, until they're reopened. */
  private readonly dead = new Map<string, Pick<AgentSession, "error" | "crash">>();
  /**
   * Sessions put to sleep (or shown while asleep), kept so their watchers stay on them, with
   * their close in the agent, which a wake waits for.
   */
  private readonly sleeping = new Map<string, { live: LiveSession; closed: Promise<void> }>();
  /** When each loaded session last had input (created, loaded, prompted, answered) or ended a turn, by `now`. */
  private readonly lastInput = new Map<string, number>();
  private readonly now: () => number;
  private readonly listeners = new Set<(e: AgentEvent) => void>();
  /** The briefing each session's next prompt will carry, being written or written (see prepareBriefing). */
  private readonly prepared = new Map<
    string,
    { briefing?: Briefing; done: boolean; written: Promise<Briefing | undefined>; previous?: Briefing }
  >();
  /** Sessions whose next prompt's briefing is being written: another prompt is refused meanwhile. */
  private readonly briefing = new Set<string>();
  /** Sessions running a turn of one of our prompts, whose briefing (if any) went with it. */
  private readonly prompting = new Set<string>();
  /**
   * Sessions being loaded to be shown (after a restart), or shown while crashed, showing their chat
   * from the activity log meanwhile; a load takes this view over.
   */
  private readonly previews = new Map<string, LiveSession>();

  constructor(private readonly opts: AgentManagerOptions) {
    this.now = opts.now ?? Date.now;
    this.hosts = new Map([...Object.entries(opts.hosts ?? {}), [LOCAL_HOST, localHost(opts.command, opts.roots)]]);
  }

  /** The hosts agents can run on, by name; the local one first. */
  hostNames(): string[] {
    return [LOCAL_HOST, ...[...this.hosts.keys()].filter((h) => h !== LOCAL_HOST)];
  }

  /** Each host, local first: its allowed folders, whether its agent process is up, and why it last failed to start. */
  hostInfo(): HostInfo[] {
    return this.hostNames().map((name) => {
      const error = this.hostError(name);
      const { roots, command, prefix, machine, sitesAddress } = this.host(name);
      return {
        name,
        roots: [...roots],
        // This machine's agent command is Meatspace's own.
        ...(name !== LOCAL_HOST && command && { command: [command.command, ...command.args] }),
        ...(machine && { client: true }),
        ...(prefix?.length && { prefix: [...prefix] }),
        ...(sitesAddress && { sitesAddress }),
        connected: this.isUp(name),
        ...(error ? { error } : {}),
      };
    });
  }

  /** The folders agents on this machine may work in from now on. */
  setLocalRoots(roots: readonly string[]) {
    this.hosts.set(LOCAL_HOST, localHost(this.opts.command, roots));
  }

  /**
   * Adds another host, or changes one. Its folders and prefix apply from now on; its command the
   * next time its agent process starts.
   */
  setHost(name: string, host: Host) {
    if (name === LOCAL_HOST) throw new ConflictError(`${LOCAL_HOST} is this machine`);
    const before = this.hosts.get(name);
    this.hosts.set(name, host);
    // Reached another way now, which the processes there aren't: their sessions go on in new ones.
    if (before && !before.machine !== !host.machine) this.stopRuntime(name, true);
  }

  /** Removes another host, stopping its agent process; refused while a session is on it. */
  removeHost(name: string) {
    if (name === LOCAL_HOST) throw new ConflictError(`${LOCAL_HOST} is this machine`);
    this.host(name);
    if (this.opts.registry.list().some((r) => r.host === name))
      throw new ConflictError(`agent sessions are on ${name}`);
    this.stopRuntime(name);
    this.hosts.delete(name);
  }

  /**
   * Kills the host's agent process, if it has one, its sessions crashing as if it had died (a killed
   * process reports no exit of its own), and forgets why it last failed. With `lost` they aren't crashed: they're
   * loaded again when they're used, and a turn that was cut off is resumed.
   */
  private stopRuntime(host: string, lost = false) {
    this.clientGone.delete(host);
    for (const cli of CLIS) {
      const key = runtimeKey(host, cli);
      this.startErrors.delete(key);
      this.starts.get(key)?.abort();
      const running = this.runtimes.get(key);
      if (!running) continue;
      this.onExit(host, cli, running, { reason: `host ${host} was removed`, status: Promise.resolve({}), lost });
      void running.then(
        (r) => r.kill(),
        () => undefined,
      );
    }
  }

  /** Calls `listener` with every AgentEvent, synchronously, after the session's state reflects it. */
  on(listener: (e: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The text of the session's last agent message, if it's shown (loaded or asleep after a load). */
  lastMessage(id: string): string | undefined {
    return (this.live.get(id)?.live ?? this.sleeping.get(id)?.live)?.lastAgentText();
  }

  list(): AgentSession[] {
    return this.opts.registry.list().map((r) => this.sessionOf(r));
  }

  /** The agent session of the space, if it has one: found without listing every session, as listing the spaces asks it of each. */
  ofSpace(spaceId: string): AgentSession | undefined {
    const r = this.opts.registry.list().find((r) => r.spaceId === spaceId);
    return r && this.sessionOf(r);
  }

  private sessionOf(r: SessionRecord): AgentSession {
    return this.get(r.id) ?? toSession(r, "idle");
  }

  /** A known session and its state, or undefined. */
  get(id: string): AgentSession | undefined {
    const session = this.stateOf(id);
    if (!session) return undefined;
    const offline = this.offline(session.host ?? LOCAL_HOST);
    const loginRequired = !!this.opts.registry.get(id)?.loginWait;
    if (!offline && !loginRequired) return session;
    return { ...session, ...(offline && { offline }), ...(loginRequired && { loginRequired }) };
  }

  /** The host's folders, files, agent CLIs and so on; undefined if Meatspace can't reach them. */
  workOn(host: string): HostWork | undefined {
    return this.host(host).work;
  }

  /**
   * An agent CLI on the host is logged in again: its sessions there that waited for it run the turn
   * that failed, then `host_up` delivers what waits in their inboxes.
   */
  loginRestored(host: string, cli: AgentCliId = "claude") {
    const waiting = this.waitingForLogin().filter((r) => (r.host ?? LOCAL_HOST) === host && cliOf(r) === cli);
    if (!waiting.length) return;
    for (const { id } of waiting) this.opts.registry.update(id, { loginWait: undefined });
    // The failed turns start first, so what waits in the inboxes comes after them.
    const retries = waiting.flatMap(({ id, loginWait }) =>
      loginWait?.retry ? [this.retryTurn(id, loginWait.retry)] : [],
    );
    void Promise.all(retries).then(() => this.emit({ type: "host_up", host }));
  }

  /** Runs a turn that failed for the login again, loading the session first if it was put to sleep meanwhile. */
  private async retryTurn(id: string, retry: LoginRetry) {
    try {
      await this.open(id);
    } catch (e) {
      // Still not logged in: it waits again, turn and all.
      if (isAuthRequired(e)) return this.waitForLogin(id, retry);
      return this.opts.record(id, {
        type: "error",
        message: `the turn waiting for the login failed: ${(e as Error).message}`,
      });
    }
    const loaded = this.live.get(id);
    if (loaded?.live.session.state === "idle") {
      // The turn that failed never got its context through, so it's all told again.
      if (this.cliFor(loaded.cli).needsContext) this.workflowsTold(id).set(undefined);
      const prompt: acp.ContentBlock[] = [
        ...this.contextFor(loaded, id, retry.text),
        { type: "text", text: retry.text },
      ];
      const { answersUser, byAgent } = this.lastTurn(id);
      loaded.live.startTurn(answersUser, byAgent);
      this.runTurn(id, loaded, prompt, retry.fromUser, retry.update ?? retry.fromUser);
    } else
      this.opts.record(id, { type: "error", message: "the turn waiting for the login didn't run: the agent was busy" });
  }

  /** Hosts with sessions waiting for a login. */
  hostsWaitingForLogin(): Set<string> {
    return new Set(this.waitingForLogin().map((r) => r.host ?? LOCAL_HOST));
  }

  private waitingForLogin() {
    return this.opts.registry.list().filter((r) => r.loginWait);
  }

  /** Marks the session as waiting for a login, keeping `retry`, the turn that failed, if any. */
  private waitForLogin(id: string, retry?: LoginRetry) {
    this.opts.registry.update(id, { loginWait: retry ? { retry } : {} });
    this.emit({ type: "login_required", id });
  }

  private refuseWaitingForLogin(id: string) {
    if (this.opts.registry.get(id)?.loginWait) throw new LoginRequiredError("the agent CLI isn't logged in");
  }

  /**
   * The host can't be reached: its client isn't connected, or no agent process is up there and one failed to
   * start the last time it was tried.
   */
  offline(host: string): boolean {
    return this.hostError(host) !== undefined;
  }

  /** An agent process of either CLI is up on the host, and can be reached. */
  private isUp(host: string): boolean {
    return !this.clientGone.has(host) && CLIS.some((cli) => this.up.has(runtimeKey(host, cli)));
  }

  private hostError(host: string): string | undefined {
    if (this.clientGone.has(host)) return this.clientGone.get(host);
    if (this.isUp(host)) return undefined;
    return CLIS.map((cli) => this.startErrors.get(runtimeKey(host, cli))).find((e) => e !== undefined);
  }

  private hasRuntime(host: string): boolean {
    return CLIS.some((cli) => this.runtimes.has(runtimeKey(host, cli)));
  }

  /** Whether the CLI can be started on the host at all. */
  private runsOn(host: string, cli: AgentCliId): boolean {
    const { command, machine } = this.host(host);
    if (cli === "codex" && host !== LOCAL_HOST) return !!machine?.codex;
    return !!machine || !!(cli === "claude" ? command : this.opts.codex?.command);
  }

  /**
   * Starts the agent process on each offline host, and on each other host in `inUse` that hasn't
   * one, so a host that's down is marked offline, and isn't once it's back. This machine is only
   * tried again once it's offline: its agent process starts when it's first needed.
   */
  async checkHosts(inUse: Iterable<string> = []): Promise<void> {
    const untried = [...inUse].filter((h) => h !== LOCAL_HOST && !this.hasRuntime(h));
    await Promise.all(
      [...new Set([...this.hostNames().filter((h) => this.offline(h)), ...untried])].map((host) =>
        this.reach(host).catch((e) => {
          if (!(e instanceof HostError)) console.error(`checking host ${host}:`, e);
        }),
      ),
    );
  }

  private stateOf(id: string): AgentSession | undefined {
    const live = this.live.get(id)?.live ?? this.sleeping.get(id)?.live;
    if (live) return live.session;
    const record = this.opts.registry.get(id);
    if (!record) return undefined;
    const dead = this.dead.get(id);
    if (dead) return { ...toSession(record, "dead"), ...dead };
    return toSession(record, record.asleep ? "asleep" : "idle");
  }

  /** `path` as a working folder on `host`, if it's allowed there (else FolderError); see ./hosts.ts. */
  resolveFolder(path: string, host = LOCAL_HOST): string {
    return this.host(host).resolveFolder(path);
  }

  /** The subfolders of `path` on `host`, or the host's roots without one; see ./folder-list.ts. */
  listFolders(host: string, path?: string): Promise<FolderListing> {
    return this.work(host, "its folders can't be listed").listFolders(this.host(host).roots, path);
  }

  /** The subfolders of `path` on this machine, if it's at or under one of `roots` (any, not only the allowed ones); the caller decides who may ask. */
  listLocalFoldersUnder(roots: readonly string[], path?: string): Promise<FolderListing> {
    return this.work(LOCAL_HOST, "its folders can't be listed").listFolders(roots, path);
  }

  /** Saves a file attached to a message to the space, in the folder `dir` gives, on `host`, and returns its full path there; see ./attachments.ts. */
  async attach(host: string, spaceId: string, dir: () => Promise<string>, name: string, base64: string) {
    const { machine, prefix = [] } = this.host(host);
    if (machine) return machine.attach(spaceId, name, new Uint8Array(Buffer.from(base64, "base64")));
    this.work(host, "files can't be saved there");
    return saveAttachment(prefix, await dir(), name, base64);
  }

  /** The folders a session on `host` may read without asking: the attachments, on this machine. */
  private readableOn(host: string) {
    return host === LOCAL_HOST ? this.opts.readableDirs : undefined;
  }

  /** The host's folders, files and so on; FolderError, saying `unless` can't happen, if Meatspace can't reach them. */
  work(host: string, unless: string): HostWork {
    const { work } = this.host(host);
    if (!work) throw new FolderError(`${host} has no command prefix in settings, so ${unless}`);
    return work;
  }

  /** The host's files and so on, and its first allowed folder, where Meatspace makes new folders there. */
  remoteFolders(host: string): { work: HostWork; root: string } {
    const work = this.work(host, "folders can't be made there");
    return { work, root: this.host(host).roots[0] as string };
  }

  /** Where an agent on this machine works when its space has no folder: the first allowed folder. */
  projectsFolder(): string | undefined {
    return this.opts.roots[0];
  }

  /**
   * Starts an agent process on the host if none is running: the CLI new spaces there start on, else the other.
   * With `cli`, that one's: what waits for a session is only delivered once its own CLI runs.
   * Fails (HostError) if the host can't be reached.
   */
  async reach(host: string, cli?: AgentCliId): Promise<void> {
    if (cli) {
      await this.ensureRuntime(host, cli);
      return;
    }
    const running = CLIS.find((cli) => this.runtimes.has(runtimeKey(host, cli)));
    if (running) {
      await this.ensureRuntime(host, running);
      return;
    }
    const chosen = this.opts.defaultCli?.(host) ?? "claude";
    const first = this.runsOn(host, chosen) ? chosen : "claude";
    try {
      await this.ensureRuntime(host, first);
    } catch (e) {
      const other = CLIS.find((cli) => cli !== first && this.runsOn(host, cli));
      if (!other || !(e instanceof HostError)) throw e;
      await this.ensureRuntime(host, other).catch(() => {
        throw e;
      });
    }
  }

  /** Fails (NotFoundError) unless `name` is one of the hosts agents can run on. */
  checkHost(name: string) {
    this.host(name);
  }

  private host(name: string): Host {
    const host = this.hosts.get(name);
    if (!host) throw new NotFoundError(`no host ${name}`);
    return host;
  }

  /**
   * Starts a new agent in `cwd` on `host` (this machine by default), as the role `roleId` if
   * given, in permission mode `mode` (else the role's starting mode, else DEFAULT_MODE), on
   * `model` if given (else the role's or the agent's), as the agent of the space `spaceId` if given.
   */
  async create(
    cwd: string,
    {
      mode: asked,
      model: modelAsked,
      effort: effortAsked,
      roleId,
      spaceId,
      host = LOCAL_HOST,
      cli = "claude",
      handover,
    }: {
      mode?: string;
      model?: string;
      effort?: string;
      roleId?: string;
      spaceId?: string;
      host?: string;
      cli?: AgentCliId;
      handover?: string;
    } = {},
  ): Promise<AgentSession> {
    const folder = this.resolveFolder(cwd, host);
    const role = roleId === undefined ? undefined : this.opts.roles.load(roleId);
    const mode = asked ?? role?.permissionMode ?? DEFAULT_MODE;
    const runtime = await this.ensureRuntime(host, cli);
    const recordRole = role && roleRecord(role);
    // The tools are served before the session exists, so they learn its id once it does.
    let started: string | undefined;
    const tools = this.serveTools(runtime, host, () => started);
    const {
      sessionId: id,
      modes,
      model,
      effort,
    } = await runtime
      .newSession(
        folder,
        recordRole && sessionRole(recordRole),
        tools,
        this.opts.skillOverrides?.(),
        undefined,
        this.readableOn(host),
      )
      .catch((e) => {
        void tools?.dispose();
        throw e;
      });
    // A session id is ours to identify it by only if it's new (another host's agent could reuse one). Another
    // host's must also look like one, as it names logs and files here, and not be an ended session's or a task's.
    const unfit = isRemote({ host }) && (!SESSION_ID.test(id) || !!this.opts.history?.(id).length);
    if (unfit || this.opts.registry.get(id) || this.live.has(id)) {
      void runtime.closeSession(id).catch(() => undefined);
      void tools?.dispose();
      throw new HostError(`host ${host} returned a session id that is taken or malformed`);
    }
    started = id;
    const record: SessionRecord = {
      id,
      cwd: folder,
      title: titleOf(role, folder),
      createdAt: new Date().toISOString(),
      ...(recordRole ? { role: recordRole } : {}),
      ...(spaceId ? { spaceId } : {}),
      ...(host !== LOCAL_HOST ? { host } : {}),
      ...(cli !== "claude" ? { cli } : {}),
      ...(handover ? { handover } : {}),
    };
    this.opts.registry.add(record);
    this.opts.record(id, {
      type: "session_created",
      cwd: folder,
      ...(recordRole ? { role: { id: recordRole.id, version: recordRole.version } } : {}),
    });
    const live = this.liveSession({
      ...toSession(record, "idle"),
      modes,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    });
    this.live.set(id, { live, runtime, tools, host, cli });
    this.touch(id);
    await this.startIn(live, runtime, mode);
    if (modelAsked) await this.startOn(live, runtime, modelAsked);
    if (effortAsked) await this.startEffort(live, runtime, effortAsked);
    this.recordOffered(live);
    this.shareModels(id, host);
    this.emit({ type: "ready", id });
    return live.session;
  }

  /**
   * Switches the loaded session's permission mode. The new mode shows at once; if the agent runs
   * it as another mode (e.g. Claude's fallback when the model has no `auto`), its update follows.
   */
  async setMode(id: string, modeId: string) {
    if (this.setUnloaded(id, "mode", modeId)) return;
    const { live, runtime, host } = this.loaded(id);
    this.refuseDisconnected(host);
    this.touch(id);
    await this.applyMode(live, runtime, modeId);
  }

  /**
   * Picks a mode or model for a session that isn't loaded (asleep, or not opened since a restart):
   * it's recorded, shown, and applied when the session next loads. False if it's loaded or loading.
   */
  private setUnloaded(id: string, what: "mode" | "model" | "effort", value: string): boolean {
    if (this.live.has(id) || this.loading.has(id)) return false;
    const session = this.get(id);
    if (!session) throw new NotFoundError(`no session ${id}`);
    const offered =
      what === "mode" ? session.modes?.availableModes.map((m) => m.id) : session[what]?.options.map((o) => o.value);
    if (!offered) throw new ConflictError(`session is not loaded and its ${what}s aren't known yet`);
    if (!offered.includes(value)) throw new SessionOptionError(`no ${what} ${value}`);
    this.opts.registry.update(id, { [what]: value });
    this.refreshShown(id);
    return true;
  }

  /** Updates the view of an unloaded session, if it's being shown, from its record. */
  private refreshShown(id: string) {
    const shown = this.sleeping.get(id)?.live ?? this.previews.get(id);
    const record = this.opts.registry.get(id);
    if (!shown || !record) return;
    const { modes, model, effort } = toSession(record, shown.session.state);
    shown.setSession({ ...shown.session, modes, model, effort });
  }

  /**
   * Gives the host's unloaded sessions the models it has just offered session `from`, so ones asleep
   * since before an agent upgrade offer the new ones without waking. Each host has its own agent.
   */
  private shareModels(from: string, host: string) {
    const source = this.opts.registry.get(from);
    const fresh = source?.offered;
    if (!source || !fresh) return;
    for (const record of this.opts.registry.list()) {
      const { id } = record;
      if ((record.host ?? LOCAL_HOST) !== host || cliOf(record) !== cliOf(source)) continue;
      if (this.live.has(id) || this.loading.has(id)) continue;
      const offered = withFreshModels(record, fresh);
      if (!offered || isDeepStrictEqual(offered, record.offered)) continue;
      this.opts.registry.update(id, { offered });
      this.refreshShown(id);
    }
  }

  /** Switches the loaded session's model to one the agent offers, and records it so a reload keeps it. */
  async setModel(id: string, value: string) {
    if (this.setUnloaded(id, "model", value)) return;
    const { live, runtime, host } = this.loaded(id);
    this.refuseDisconnected(host);
    this.touch(id);
    await this.applyModel(live, runtime, value);
    this.opts.registry.update(id, { model: value });
  }

  /** Switches the loaded session's thinking level to one its model offers, and records it so a reload keeps it. */
  async setEffort(id: string, value: string) {
    if (this.setUnloaded(id, "effort", value)) return;
    const { live, runtime, host } = this.loaded(id);
    this.refuseDisconnected(host);
    this.touch(id);
    await this.applyEffort(live, runtime, value);
    this.opts.registry.update(id, { effort: value });
  }

  /** Puts a session that's just been created or loaded on thinking level `effort`; if it can't, the chat says why. */
  private async startEffort(live: LiveSession, runtime: Runtime, effort: string) {
    // A model without thinking levels, or one that doesn't offer this level, keeps its own.
    if (!live.session.effort?.options.some((o) => o.value === effort) || live.session.effort.current === effort) return;
    await this.applyEffort(live, runtime, effort).catch((e: Error) => live.addError(e.message));
  }

  private async applyEffort(live: LiveSession, runtime: Runtime, value: string) {
    const { id, effort } = live.session;
    if (!effort) throw new SessionOptionError("the model has no thinking levels");
    if (!effort.options.some((o) => o.value === value)) throw new SessionOptionError(`no thinking level ${value}`);
    try {
      const after = await runtime.setEffort(id, value);
      live.setSession({ ...live.session, effort: after ?? { ...effort, current: value } });
    } catch (e) {
      throw new SessionOptionError(
        `setting thinking level ${value} failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Puts a session that's just been created or loaded on `model`, and records it so a reload keeps
   * it. If it can't, the chat says why. Agents without a model choice are left as they are.
   */
  private async startOn(live: LiveSession, runtime: Runtime, model: string) {
    if (!live.session.model || live.session.model.current === model) return;
    await this.applyModel(live, runtime, model).then(
      () => this.opts.registry.update(live.session.id, { model }),
      (e: Error) => live.addError(e.message),
    );
  }

  private async applyModel(live: LiveSession, runtime: Runtime, value: string) {
    const { id, model } = live.session;
    if (!model) throw new SessionOptionError("the agent has no model choice");
    if (!model.options.some((o) => o.value === value)) throw new SessionOptionError(`no model ${value}`);
    try {
      const after = await runtime.setModel(id, value);
      // The new model may offer other thinking levels (or none).
      // In a fast turn the new model is still on low: the session's own level is what's put back, if it has it.
      const own = this.live.get(id)?.lowered ? live.session.effort?.current : undefined;
      const effort = after.effort?.options.some((o) => o.value === own)
        ? { ...after.effort, current: own as string }
        : after.effort;
      live.setSession({ ...live.session, model: after.model ?? { ...model, current: value }, effort });
    } catch (e) {
      throw new SessionOptionError(`setting model ${value} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Puts a session that's just been created or loaded into `mode`, explicitly rather than leaving
   * it to Claude's settings. If it can't (not offered, refused, or run as another mode), it falls
   * back to SAFE_MODE and the chat says why. Agents without modes are left as they are.
   */
  private async startIn(live: LiveSession, runtime: Runtime, asked: string) {
    const mode = this.cliOn(live.session.host ?? LOCAL_HOST, live.session.cli ?? "claude").startMode(asked);
    const current = () => live.session.modes?.currentModeId;
    if (current() === undefined) return;
    if (current() === mode) {
      this.opts.record(live.session.id, { type: "mode_change", modeId: mode, by: "client" });
      return this.opts.registry.update(live.session.id, { mode });
    }
    await this.applyMode(live, runtime, mode).catch((e: Error) => live.addError(e.message));
    if (current() === mode || current() === SAFE_MODE) return;
    live.addError(`can't start in mode ${mode}; using ${SAFE_MODE}`);
    await this.applyMode(live, runtime, SAFE_MODE).catch((e: Error) => live.addError(e.message));
  }

  /** Sets the mode and records the one the agent ended up in, so a reload restores it. */
  private async applyMode(live: LiveSession, runtime: Runtime, modeId: string) {
    const { id, modes } = live.session;
    if (!modes) throw new SessionOptionError("the agent has no permission modes");
    if (!modes.availableModes.some((m) => m.id === modeId)) throw new SessionOptionError(`no mode ${modeId}`);
    this.setCurrentMode(live, modeId);
    try {
      await runtime.setMode(id, modeId);
    } catch (e) {
      if (live.session.modes?.currentModeId === modeId) this.setCurrentMode(live, modes.currentModeId);
      throw new SessionOptionError(`setting mode ${modeId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    const current = live.session.modes?.currentModeId;
    // If the agent ran it as another mode, its own update records that.
    if (current === modeId) this.opts.record(id, { type: "mode_change", modeId, by: "client" });
    this.opts.registry.update(id, { mode: current });
  }

  /**
   * The session to show, never loading it: the loaded one if it is, otherwise its chat rebuilt from
   * the activity log (asleep, crashed, or just not loaded) until something that needs it loads it:
   * a prompt, a command, a delivery or a wake, which take this view over.
   */
  view(id: string): Promise<LiveSession> {
    const sleeping = this.sleeping.get(id);
    if (sleeping) return Promise.resolve(sleeping.live);
    const shown = this.previews.get(id) ?? this.live.get(id)?.live;
    if (shown) return Promise.resolve(shown);
    const record = this.opts.registry.get(id);
    if (!record) return Promise.reject(new NotFoundError(`no session ${id}`));
    const dead = this.dead.get(id);
    if (dead) {
      // A crashed one is shown as it is, from its log, until it's restarted: the restart takes this view over.
      const live = this.shownFromLog(record, "dead");
      live.setSession({ ...live.session, ...dead });
      this.previews.set(id, live);
      return Promise.resolve(live);
    }
    const live = this.shownFromLog(record, record.asleep ? "asleep" : "idle");
    if (record.asleep && !this.loading.has(id)) {
      this.sleeping.set(id, { live, closed: Promise.resolve() });
      return Promise.resolve(live);
    }
    this.previews.set(id, live);
    return Promise.resolve(live);
  }

  /**
   * A space's crashed agent takes nothing until it's restarted (woken), so it stays crashed until
   * then. Other sessions are loaded again by a prompt, which is how a remote host's sessions come
   * back once it's reachable.
   */
  private refuseCrashedSpaceAgent(id: string) {
    if (this.dead.has(id) && this.opts.registry.get(id)?.spaceId)
      throw new ConflictError("the agent crashed: restart it first");
  }

  /** Whether a crashed session is being restarted: loaded again after its agent process died. */
  restarting(id: string): boolean {
    return this.loading.has(id) && this.dead.has(id);
  }

  /** Wakes a sleeping session, or restarts a crashed one (any other is just loaded if it isn't). */
  async wake(id: string): Promise<AgentSession> {
    return (await this.open(id)).session;
  }

  /**
   * The loaded session, loading it from its transcript first if needed (which wakes a sleeping
   * one). Concurrent opens share one load.
   */
  open(id: string): Promise<LiveSession> {
    const inProgress = this.loading.get(id);
    if (inProgress) return inProgress;
    const loaded = this.live.get(id);
    if (loaded) return Promise.resolve(loaded.live);
    const load = this.load(id).finally(() => this.loading.delete(id));
    this.loading.set(id, load);
    return load;
  }

  /**
   * Starts a turn with `text`, with the session's briefing on top unless `text` is one of the
   * session's slash commands (which must start its prompt; the briefing waits for the
   * next prompt). A briefing that fails is left out. `fromUser`: the prompt came
   * from the user (their message, or a task of theirs that shows in What's new), not another agent.
   * `update`: the turn gives the space new updates (default: when `fromUser`); other agents' turns set it, bar briefings.
   * `sentByUser`: the user sent it just now, so its reply always shows (default: `fromUser`; a schedule of theirs isn't).
   * `continues`: Meatspace carrying on the last turn, so its reply is owed to whoever that one's was.
   * `skipBriefing`: no briefing, so the next prompt gets what this one would have.
   */
  async prompt(
    id: string,
    text: string,
    {
      fromUser = false,
      update: news,
      skipBriefing = false,
      continues = false,
      sentByUser,
      byAgent: fromAgent = false,
      wrote = text,
      fast = false,
      asks,
    }: {
      fromUser?: boolean;
      update?: boolean;
      skipBriefing?: boolean;
      continues?: boolean;
      sentByUser?: boolean;
      /** Another agent sent it. */
      byAgent?: boolean;
      /** What the user wrote or did, if `text` isn't just that (they ran a workflow, say). */
      wrote?: string;
      /** Runs this turn at low effort; see `atLowEffort`. */
      fast?: boolean;
      /** The asks its turn is about (see AgentEvent); the user's own message gets a new one if there's none. */
      asks?: string[] | undefined;
    } = {},
  ) {
    const update = news ?? fromUser;
    this.refuseCrashedSpaceAgent(id);
    this.refuseWaitingForLogin(id);
    this.refuseDisconnected(this.opts.registry.get(id)?.host ?? LOCAL_HOST);
    // A try rather than .catch(), which would add a tick after the load for an end() to get in before the prompt.
    try {
      await this.open(id);
    } catch (e) {
      if (!isAuthRequired(e)) throw e;
      this.waitForLogin(id);
      throw new LoginRequiredError("the agent CLI isn't logged in");
    }
    const brief = !skipBriefing && !this.isCommand(id, text);
    const idle = () => {
      const loaded = this.loaded(id);
      if (loaded.live.session.state !== "idle") throw new ConflictError(`session is ${loaded.live.session.state}`);
      if (this.briefing.has(id)) throw new ConflictError("session is taking another prompt");
      // Claude Code is in a turn of its own that we haven't seen start: a prompt now would be folded into it
      // without a turn of its own. The user's message goes anyway; anything else waits for that turn's end.
      if (loaded.live.hookTurn && !fromUser) throw new ConflictError("session is in a turn Claude Code started");
      return loaded;
    };
    let briefing: Briefing | undefined;
    if (brief && this.opts.brief) {
      if (fromUser) {
        // The user's message never waits for a briefing: it goes with the one that's ready; with none (a quick send,
        // a slow summarizer, a restart) it goes at once with the plain facts from the log, so the chip still clears.
        briefing = this.takeReady(id);
        if (!briefing) {
          this.prepared.delete(id);
          briefing = await this.plainBriefing(id);
        }
      } else {
        // Refused before the briefing is written, if it would be after; and kept awake meanwhile.
        idle();
        this.touch(id);
        this.briefing.add(id);
        try {
          // What's written ahead may predate what this prompt's turn is about (an inbox briefing, say): a fresh one is written.
          if (this.prepared.get(id)?.done) this.prepared.delete(id);
          briefing = await this.prepareBriefing(id);
          this.prepared.delete(id);
        } finally {
          this.briefing.delete(id);
        }
      }
    }
    // No await between the state check and `running`, so a second prompt is refused.
    const loaded = idle();
    if (fromUser) loaded.live.hookTurn = false;
    const context = this.contextFor(loaded, id, text);
    const handover = text.startsWith("/") ? undefined : loaded.live.session.handover;
    if (handover) text = `${handover}\n\n${text}`;
    if (briefing?.text) text = `${briefing.text}\n\n${text}`;
    const prompt: acp.ContentBlock[] = [{ type: "text", text }];
    const cutOff = continues ? this.lastTurn(id) : undefined;
    const answersUser = (sentByUser ?? fromUser) || !!cutOff?.answersUser;
    const byAgent = fromAgent || !!cutOff?.byAgent;
    loaded.live.addUserMessage(prompt, false, answersUser, byAgent);
    this.opts.record(id, {
      type: "prompt",
      text,
      ...(answersUser && { answersUser }),
      ...(byAgent && { byAgent }),
      ...((sentByUser ?? fromUser) && { wrote }),
    });
    briefing?.accept();
    if (handover) {
      this.opts.registry.update(id, { handover: undefined });
      loaded.live.setSession({ ...loaded.live.session, handover: undefined });
    }
    if (sentByUser ?? fromUser) {
      asks ??= [randomUUID()];
      this.userWrote(id, wrote, { ask: asks[0] });
    }
    this.runTurn(id, loaded, [...context, ...prompt], fromUser, update, {
      fast,
      asks: asks ?? (continues ? undefined : []),
    });
  }

  /** The user's message is with the agent, or waits for it. */
  userWrote(id: string, text: string, { ask, waiting }: { ask?: string | undefined; waiting?: true } = {}) {
    this.emit({ type: "user_message", id, text, ...(ask && { ask }), ...(waiting && { waiting }) });
  }

  /** Who the session's last turn was for, from the log: the live session forgets on a reload. */
  private lastTurn(id: string) {
    return lastTurnFromLog(this.opts.history?.(id) ?? []);
  }

  /** The agent marked its space as needing the user: like a question, that shows what its turn says, flagged or not. */
  asksUser(id: string) {
    this.loadedLive(id)?.markAsking();
  }

  /**
   * What goes with a prompt to a session without our hooks, as blocks of their own that the chat doesn't show.
   * Nothing with one of the agent's own commands, which must start its prompt.
   */
  private contextFor(loaded: Loaded, id: string, text: string): acp.ContentBlock[] {
    const { live, cli, context } = loaded;
    if (!this.cliFor(cli).needsContext) return [];
    const command = /^\/(\S+)/.exec(text)?.[1];
    if (command && live.commands.some((c) => c.name === command)) return [];
    loaded.context = undefined;
    return [context, this.opts.context?.prompt(id, text)].flatMap((c) => (c ? [contextBlock(c)] : []));
  }

  /** Puts `text` into the running turn as context; kept for the next prompt if none takes it. */
  private async addContext(id: string, text: string) {
    const loaded = this.live.get(id);
    if (!loaded) return;
    const taken = await loaded.runtime.steer(id, [contextBlock(text)]).catch(() => false);
    if (!taken) loaded.context = [loaded.context, text].filter(Boolean).join("\n\n");
  }

  /** The CLI as it's spoken to on that host. */
  private cliOn(host: string, id: AgentCliId): AgentCli {
    const { machine } = this.host(host);
    const cli = (id === "codex" && machine?.codex) || this.cliFor(id);
    return machine?.limited?.(cli) ?? cli;
  }

  /** How sessions of `cli` are spoken to. */
  private cliFor(cli: AgentCliId): AgentCli {
    if (cli === "claude") return claudeCli;
    if (!this.opts.codex) throw new ConflictError("Codex isn't set up here");
    return this.opts.codex.cli;
  }

  /**
   * Runs `turn`, at low effort if it's `fast`, then puts the session's own effort back. Only the running
   * session is told: nothing records or shows the low level, so a restart or a reload comes back on the
   * session's own. If putting it back fails, the next turn tries again first.
   */
  private async atLowEffort(id: string, loaded: Loaded, fast: boolean, turn: () => Promise<acp.StopReason>) {
    const { live, runtime } = loaded;
    const { effort } = live.session;
    loaded.stopped = false;
    const lower = fast && effort?.current !== "low" && !!effort?.options.some((o) => o.value === "low");
    if (lower) {
      loaded.lowered = true;
      await runtime.setEffort(id, "low").catch((e: Error) => live.addError(`fast mode didn't take: ${e.message}`));
    } else await this.restoreEffort(id, loaded);
    try {
      // Stopped before the prompt went, when the agent had no turn yet to stop.
      return loaded.stopped ? "cancelled" : await turn();
    } finally {
      if (lower) await this.restoreEffort(id, loaded);
    }
  }

  private async restoreEffort(id: string, loaded: Loaded) {
    if (!loaded.lowered) return;
    const { live, runtime } = loaded;
    const own = live.session.effort?.current;
    try {
      if (own) await runtime.setEffort(id, own);
      loaded.lowered = false;
    } catch (e) {
      // A dead process takes the low level with it.
      if (live.session.state === "running")
        live.addError(`setting the thinking level back failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Sends `text` into the turn that's running (steering), shown in the chat as a steering message. Resolves
   * whether it went in: false when no turn of ours is running, in which case it's a prompt's to send.
   * Claude Code can take it mid-turn, but a prompt sent then is folded into the turn without a turn of
   * its own; this is the adapter's steering request, which is how it's meant to be sent.
   * `wrote`, `asks`: as for `prompt`.
   */
  async steer(
    id: string,
    text: string,
    { fromUser = false, wrote = text, asks }: { fromUser?: boolean; wrote?: string; asks?: string[] | undefined } = {},
  ): Promise<boolean> {
    const loaded = this.loaded(id);
    this.refuseDisconnected(loaded.host);
    if (loaded.live.session.state !== "running") return false;
    const prompt: acp.ContentBlock[] = [{ type: "text", text }];
    if (!(await loaded.runtime.steer(id, prompt))) return false;
    this.touch(id);
    loaded.live.addUserMessage(prompt, true, fromUser);
    this.opts.record(id, { type: "prompt", text, steering: true, ...(fromUser && { answersUser: true, wrote }) });
    asks ??= fromUser ? [randomUUID()] : [];
    if (fromUser) this.userWrote(id, wrote, { ask: asks[0] });
    this.emit({ type: "steered", id, asks });
    return true;
  }

  /** Runs a turn with `prompt`, already shown and recorded as the user's message. */
  private runTurn(
    id: string,
    loaded: Loaded,
    prompt: acp.ContentBlock[],
    fromUser: boolean,
    update: boolean,
    { fast = false, asks }: { fast?: boolean; asks?: string[] | undefined } = {},
  ) {
    const { live, runtime } = loaded;
    this.touch(id);
    const lastPromptAt = new Date(this.now()).toISOString();
    this.opts.registry.update(id, { lastPromptAt, limit: undefined });
    live.setSession({ ...live.session, lastPromptAt, state: "running", error: undefined });
    this.emit({ type: "turn_start", id, ...(asks && { asks }) });
    this.prompting.add(id);
    const run = () => runtime.prompt(id, prompt);
    const turn = fast || loaded.lowered ? this.atLowEffort(id, loaded, fast, run) : run();
    const settle = () => this.prompting.delete(id);
    turn.then(settle, settle);
    turn.then(
      (stopReason) => {
        // An agent that was ended mid-turn is gone: nothing more to record.
        if (!this.opts.registry.get(id)) return;
        this.opts.record(id, { type: "turn_end", stopReason });
        // The next prompt's briefing is written while the session is idle, so it's ready by then.
        if (this.opts.brief && this.opts.briefAhead !== false) void this.prepareBriefing(id);
        // Idle time counts from the end of a turn, so a long one isn't slept as soon as it ends.
        this.touch(id);
        this.reapEnded(live, id);
        if (stopReason !== "end_turn" && stopReason !== "cancelled") live.addError(`turn stopped: ${stopReason}`);
        if (live.session.state !== "running") return;
        const ended = live.endTurn(stopReason);
        this.setState(live, "idle");
        this.emit({ type: "turn_end", id, stopReason, fromUser, update, ...ended });
      },
      (e: Error) => {
        // A dead process has already marked the session dead.
        if (live.session.state !== "running") return;
        // The turn runs again once the CLI is logged in; until then it isn't over.
        if (isAuthRequired(e)) {
          this.setState(live, "idle");
          return this.waitForLogin(id, { text: textOf(prompt), fromUser, update });
        }
        if (isCliGone(e)) return void this.crash(id, loaded, "the session's agent process died");
        live.addError(e.message);
        const limit = limitError(e);
        if (limit) this.markCutOff(id, live, limit.resetsAt);
        live.endTurn("error");
        this.setState(live, "idle");
        this.emit({ type: "turn_end", id, stopReason: `error: ${e.message}`, fromUser, update });
      },
    );
  }

  /**
   * Something changed that the session's next briefing should cover: the one written ahead is written again
   * (after the one being written, which may have missed it), so it's ready by the next prompt. Resolves when it is. `force`: even with `briefAhead` off.
   */
  async refreshBriefing(id: string, { force = false } = {}): Promise<void> {
    if (!this.opts.brief || !this.opts.registry.get(id) || (!force && this.opts.briefAhead === false)) return;
    const current = this.prepared.get(id);
    if (current && !current.done) await current.written;
    // Another refresh got there first while this one waited: its briefing is as fresh.
    const now = this.prepared.get(id);
    if (now !== current) return void (await now?.written);
    // The one that's ready stays, for a message that comes while the new one is written.
    this.prepared.delete(id);
    await this.prepareBriefing(id, current?.done ? current.briefing : current?.previous);
  }

  /** Starts writing the session's next briefing, unless it already is; resolves with it. */
  prepareBriefing(id: string, previous?: Briefing): Promise<Briefing | undefined> {
    const have = this.prepared.get(id);
    if (have) return have.written;
    const entry: {
      briefing?: Briefing;
      done: boolean;
      written: Promise<Briefing | undefined>;
      previous?: Briefing;
    } = { done: false, written: Promise.resolve(undefined), previous };
    entry.written = this.opts.brief!(id)
      .catch((e: Error) => {
        this.opts.record(id, { type: "error", message: `briefing failed: ${e.message}` });
        return undefined;
      })
      .then((briefing) => {
        entry.briefing = briefing;
        entry.done = true;
        return briefing;
      });
    this.prepared.set(id, entry);
    return entry.written;
  }

  /**
   * The briefing the session's next message would carry, to look at: the one written ahead, else one is written now.
   * It's kept for that message, and nothing is accepted. None if it couldn't be written.
   */
  nextBriefing(id: string): Promise<Briefing | undefined> {
    const have = this.prepared.get(id);
    // One with no text was written before there was anything to show, or threw: it's written again.
    if (have?.done && !have.briefing?.text) this.prepared.delete(id);
    return this.prepareBriefing(id);
  }

  /** A briefing from the log alone, with no summary (nothing to wait for), for a user's message with none ready. */
  private plainBriefing(id: string): Promise<Briefing | undefined> {
    return this.opts.brief!(id, { plain: true }).catch((e: Error) => {
      this.opts.record(id, { type: "error", message: `briefing failed: ${e.message}` });
      return undefined;
    });
  }

  /** The briefing written ahead for the session, if it's ready (even one with nothing to say: accepting it moves the cursor); taking it clears it. */
  private takeReady(id: string): Briefing | undefined {
    const have = this.prepared.get(id);
    if (!have) return undefined;
    // A newer one still being written: the user's message doesn't wait for it, and goes with the one before.
    const ready = have.done ? have.briefing : have.previous;
    if (!have.done && !ready) return undefined;
    this.prepared.delete(id);
    return ready;
  }

  /**
   * The pending briefing for a turn Claude Code starts by itself (finished background work, a Monitor event, a
   * wakeup), where we send no prompt to carry it: the hook on every turn's start asks for it (see sessionMeta).
   * Nothing if the turn is one of our prompts', which carried or skipped it, or another prompt is taking it.
   */
  async autonomousBriefing(id: string): Promise<string | undefined> {
    if (this.prompting.has(id) || this.briefing.has(id)) return undefined;
    const live = this.loadedLive(id);
    if (live) live.hookTurn = true;
    if (!this.opts.brief) return undefined;
    this.briefing.add(id);
    try {
      const briefing = await this.opts.brief(id).catch((e: Error) => {
        this.opts.record(id, { type: "error", message: `briefing failed: ${e.message}` });
        return undefined;
      });
      if (!briefing?.text) return undefined;
      briefing.accept();
      this.prepared.delete(id);
      return briefing.text;
    } finally {
      this.briefing.delete(id);
    }
  }

  /**
   * The turn Claude Code started by itself stopped (its Stop hook). If we never saw it end, as with a
   * wakeup or a Monitor event that sends no task update, this is its end: what waited for it is delivered.
   * `error`: it died instead, on an API error such as the usage limit (its StopFailure hook).
   */
  autonomousTurnStopped(id: string, error?: string) {
    const live = this.loadedLive(id);
    if (!live || this.prompting.has(id)) return;
    if (error) this.noteSelfTurnFailed(id, live);
    else if (live.hookTurn) this.clearLimitCutOff(id);
    const stopReason = error ? `error: ${error}` : "end_turn";
    if (error && (live.autonomousTask || live.hookTurn)) live.addError(`turn stopped: ${error}`);
    // A turn seen starting (a "stopped" notice on load, say) has no start hook to have marked it, yet this is its end too.
    if (live.autonomousTask) {
      this.opts.record(id, {
        type: "background_task",
        taskId: live.autonomousTask,
        state: error ? "failed" : "completed",
      });
      return this.endAutonomousTurn(id, live, stopReason);
    }
    if (!live.hookTurn) return;
    live.hookTurn = false;
    if (live.session.state === "idle" && this.mayTakeTurn(live)) {
      this.reapEnded(live, id);
      const ended = live.endTurn(stopReason);
      this.emit({ type: "turn_end", id, stopReason, fromUser: false, update: true, ...ended });
    }
  }

  /** A turn Claude Code started itself failed: on the usage limit if that's what the agent last said. */
  private noteSelfTurnFailed(id: string, live: LiveSession) {
    if (isLimitMessage(live.lastAgentText() ?? "")) this.markCutOff(id, live);
    else this.clearLimitCutOff(id);
  }

  /** Marks a session whose turn the usage limit cut off, unless there's no asking its machine when the limit resets. */
  private markCutOff(id: string, { session }: LiveSession, resetsAt?: string) {
    const record = this.opts.registry.get(id);
    if (!record || !this.opts.resumeAfterLimit?.()) return;
    if (isRemote(session) && !this.hosts.get(session.host as string)?.machine) return;
    const notBefore = notBeforeFor(resetsAt ?? record.limit?.notBefore, record.limitResumedAt, this.now());
    this.opts.registry.update(id, { limit: { ...(notBefore && { notBefore }) } });
  }

  /** The sessions the usage limit cut off that haven't had a turn or a stop since. */
  limitCutOffs(): { id: string; notBefore?: string; cli?: AgentCliId; host?: string }[] {
    return this.opts.registry
      .list()
      .flatMap(({ id, limit, cli, host }) =>
        limit ? [{ id, ...limit, ...(cli && { cli }), ...(host && { host }) }] : [],
      );
  }

  isCutOffByLimit(id: string): boolean {
    return !!this.opts.registry.get(id)?.limit;
  }

  /** Not to be resumed before `notBefore`: the limit is still hit. */
  deferLimitResume(id: string, notBefore: string) {
    if (this.isCutOffByLimit(id)) this.opts.registry.update(id, { limit: { notBefore } });
  }

  clearLimitCutOff(id: string) {
    if (this.isCutOffByLimit(id)) this.opts.registry.update(id, { limit: undefined });
  }

  /** Prompts a session the limit cut off to carry on; one that's had a turn or a stop since is left alone. */
  async resumeCutOff(id: string, text: string) {
    if (!this.isCutOffByLimit(id)) return;
    this.opts.registry.update(id, { limitResumedAt: new Date(this.now()).toISOString() });
    await this.prompt(id, text, { continues: true });
  }

  /** Turns other hosts start by themselves, each of which sets off briefings and summaries here: limited per host. */
  private readonly ownTurns = new RateLimit();

  private mayTakeTurn({ session }: LiveSession) {
    return !isRemote(session) || this.ownTurns.allow(session.host as string);
  }

  private loadedLive(id: string): LiveSession | undefined {
    return this.live.get(id)?.live;
  }

  /** Cancels the running turn; its waiting requests (permissions, questions) resolve as cancelled. */
  async cancel(id: string) {
    // Stopped by the user: not to be resumed, even if the limit cut it off.
    this.clearLimitCutOff(id);
    const loaded = this.loaded(id);
    this.refuseDisconnected(loaded.host);
    const { live, runtime } = loaded;
    this.touch(id);
    if (live.session.state !== "running" && !live.hookTurn) {
      // Stop is also how the user clears a wait on background work that will never report back.
      this.clearBackground(live, id);
      return;
    }
    live.cancelPending();
    loaded.stopped = true;
    await runtime.cancel(id);
    // A turn Claude Code started by itself may never end (the adapter reports no end for a cancel of it, or
    // lost it in a restart), and nothing else would end it: a stop is its end.
    const turn = live.autonomousTask;
    if (turn) {
      // Closed in the log too, so a restart doesn't count it as cut off.
      this.opts.record(id, { type: "background_task", taskId: turn, state: "stopped" });
      this.endAutonomousTurn(id, live, "cancelled");
    }
    live.hookTurn = false;
    this.clearBackground(live, id);
  }

  /** Ends the tracked background work of a session: the user stopped it, or it can no longer report. */
  private clearBackground(live: LiveSession, id: string) {
    const tasks = this.background.get(id);
    for (const taskId of tasks ?? [])
      this.opts.record(id, { type: "background_task", taskId, state: "stopped", byUser: true });
    this.background.delete(id);
    this.backgroundInfo.delete(id);
    this.subagents.delete(id);
    if (live.session.background) live.setSession({ ...live.session, background: undefined, backgroundWork: undefined });
  }

  /**
   * Asks the user on session `id`'s permission card whether it may do what `toolCall` describes, as for one of its
   * agent's own tool calls, and waits for the answer: true for Allow. Cancelled (the turn cancelled) is a no.
   */
  async askUser(id: string, toolCall: acp.ToolCallUpdate): Promise<boolean> {
    const { outcome } = await this.loaded(id).live.requestPermission(
      {
        sessionId: id,
        toolCall,
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      },
      new AbortController().signal,
    );
    return outcome.outcome === "selected" && outcome.optionId === "allow";
  }

  answerPermission(id: string, requestId: string, optionId: string) {
    if (!this.loaded(id).live.answerPermission(requestId, optionId))
      throw new ConflictError("no such permission request waiting");
    this.touch(id);
  }

  /** Answers a waiting question; throws AnswerError if the content doesn't fit its schema. */
  answerQuestion(id: string, requestId: string, answer: QuestionAnswer) {
    if (!this.loaded(id).live.answerQuestion(requestId, answer)) throw new ConflictError("no such question waiting");
    this.touch(id);
    if (answer.action === "accept") this.userWrote(id, Object.values(answer.content).flat().join("\n"));
  }

  /** The loaded session's permission modes, or undefined if the agent has none. */
  modes(id: string): acp.SessionModeState | undefined {
    return this.loaded(id).live.session.modes;
  }

  /** Whether `text` runs one of the loaded session's slash commands: `/name`, then its arguments if any. */
  private isCommand(id: string, text: string) {
    const own = isRemote(this.loaded(id).live.session) ? [] : (this.opts.workflowNames?.() ?? []);
    return commandOf(text, [...this.commands(id), ...own.map((name) => ({ name }))]) !== undefined;
  }

  /** The list of workflows the session was last told, kept with it. */
  workflowsTold(id: string) {
    return {
      get: () => this.opts.registry.get(id)?.workflowsTold,
      set: (workflowsTold: string | undefined) => {
        if (this.opts.registry.get(id)) this.opts.registry.update(id, { workflowsTold });
      },
    };
  }

  /** The workflow the session was last given, kept with it (see ../flows/context.ts). */
  workflowFollowed(id: string): Following {
    return {
      get: () => this.opts.registry.get(id)?.workflowFollowed,
      set: (workflowFollowed) => {
        if (this.opts.registry.get(id)) this.opts.registry.update(id, { workflowFollowed });
      },
    };
  }

  /** The loaded session's slash commands. */
  commands(id: string): acp.AvailableCommand[] {
    return this.loaded(id).live.commands;
  }

  /** Runs one of the session's slash commands: the prompt `/name args`. Wakes a sleeping session first. */
  async runCommand(id: string, name: string, args = "", { fromUser = false, byAgent = false } = {}) {
    this.refuseCrashedSpaceAgent(id);
    await this.open(id);
    if (!this.isCommand(id, `/${name}`)) throw new NotFoundError(`no command /${name}`);
    await this.prompt(id, args.trim() ? `/${name} ${args.trim()}` : `/${name}`, { fromUser, byAgent });
  }

  /**
   * The sessions a restart would cut off at work: in a turn, with background work, or loading for a prompt. One that
   * waits on the user's answer isn't working: that can take all night.
   */
  atWork(): { id: string; doing: string }[] {
    return [...new Set([...this.loading.keys(), ...this.live.keys()])].flatMap((id) => {
      const live = this.loadedLive(id);
      if (!live || this.loading.has(id) || this.briefing.has(id)) return [{ id, doing: "starting" }];
      if ((live.session.state === "running" || live.hookTurn) && !live.hasPending) return [{ id, doing: "a turn" }];
      return this.background.get(id)?.size ? [{ id, doing: "background work" }] : [];
    });
  }

  /**
   * Puts to sleep every loaded session whose last input is at least `idleMs` old (or its host's
   * own sleep time), that has no turn running and no permission request or question waiting.
   * Returns their ids.
   */
  async sleepIdle(idleMs: number): Promise<string[]> {
    const now = this.now();
    // Another machine may not have answered at the turn's end. What it says now counts at the next check.
    for (const [id, { live }] of this.live)
      if (isRemote(live.session) && live.session.state === "idle") this.reapEnded(live, id);
    const idle = [...this.live]
      .filter(
        ([id, { live, host }]) =>
          !this.loading.has(id) &&
          live.session.state === "idle" &&
          this.hosts.get(host)?.machine?.connected() !== false &&
          !live.hasPending &&
          !this.background.get(id)?.size &&
          now - (this.lastInput.get(id) ?? now) >= (this.host(host).sleepAfterMs ?? idleMs),
      )
      .map(([id]) => id);
    await Promise.all(idle.map((id) => this.sleep(id)));
    return idle;
  }

  /**
   * Gives a session the role it should have now (the role's current version, or none), which its next
   * load passes to the agent: for a restart that picks up a changed role. A loaded session keeps the
   * one it was loaded with until then.
   */
  setRole(id: string, roleId: string | undefined) {
    const record = this.opts.registry.get(id);
    if (!record) return Promise.reject(new NotFoundError(`no session ${id}`));
    const role = roleId === undefined ? undefined : this.opts.roles.load(roleId);
    const recordRole = role && roleRecord(role);
    this.opts.registry.update(id, { role: recordRole, title: titleOf(role, record.cwd) });
  }

  /**
   * Puts one session to sleep now, as the idle check would. A turn running or a question waiting
   * is a conflict; one that isn't loaded (asleep already, or never opened) is left as it is.
   */
  async sleepNow(id: string): Promise<AgentSession> {
    const loaded = this.live.get(id);
    if (!loaded) {
      if (this.loading.has(id)) throw new ConflictError("the session is still loading");
      const session = this.get(id);
      if (!session) throw new NotFoundError(`no session ${id}`);
      return session;
    }
    this.refuseDisconnected(loaded.host);
    if (loaded.live.session.state !== "idle" || loaded.live.hasPending)
      throw new ConflictError("the session is busy: let its turn end or answer it first");
    await this.sleep(id);
    return this.get(id) as AgentSession;
  }

  /**
   * Closes the session in the agent, which stops its Claude process. It stays shown (state
   * `asleep`) until a wake or a prompt loads it again; the registry remembers it's asleep.
   */
  private async sleep(id: string) {
    const loaded = this.live.get(id);
    if (!loaded) return;
    const { live, runtime, tools } = loaded;
    // Everything up to the close is synchronous, so no prompt gets in between.
    this.live.delete(id);
    this.lastInput.delete(id);
    this.background.delete(id);
    this.backgroundInfo.delete(id);
    this.subagents.delete(id);
    // Its modes go with the process; a wake gets them again.
    // Its modes and models stay shown as they were; picking one now applies on the next load.
    this.recordOffered(live);
    // A turn of Claude Code's own goes with its process; a wake reuses this object.
    live.hookTurn = false;
    live.setSession({ ...live.session, state: "asleep", background: undefined, backgroundWork: undefined });
    this.opts.registry.update(id, { asleep: true });
    this.opts.record(id, { type: "session_slept" });
    const closed = runtime
      .closeSession(id)
      .catch((e: Error) => live.addError(`closing failed: ${e.message}`))
      .then(() => tools?.dispose());
    this.sleeping.set(id, { live, closed });
    await closed;
  }

  /**
   * Ends a session: stops its agent process (cancelling a running turn and anything waiting on the
   * user) and forgets it. One still loading is ended once it has loaded (or failed to). Its
   * transcript and activity log stay on disk. `replacedBy` names a session taking over from it.
   */
  async end(id: string, { replacedBy }: { replacedBy?: string } = {}) {
    if (!this.opts.registry.get(id)) throw new NotFoundError(`no session ${id}`);
    await this.loading.get(id)?.catch(() => undefined);
    if (!this.opts.registry.get(id)) return;
    const was = this.get(id) as AgentSession;
    const loaded = this.live.get(id);
    const shown = loaded?.live ?? this.sleeping.get(id)?.live ?? this.previews.get(id);
    const running = loaded?.live.session.state === "running";
    for (const map of [this.live, this.sleeping, this.previews, this.dead, this.lastInput]) map.delete(id);
    this.opts.registry.remove(id);
    this.opts.record(id, { type: "session_ended" });
    if (shown) {
      shown.cancelPending();
      shown.setSession({ ...shown.session, state: "dead", error: "ended", modes: undefined, model: undefined });
    }
    if (loaded) {
      if (running) await loaded.runtime.cancel(id).catch(() => undefined);
      await loaded.runtime.closeSession(id).catch(() => undefined);
      void loaded.tools?.dispose();
    }
    this.emit({ type: "ended", id, session: was, ...(replacedBy ? { replacedBy } : {}) });
  }

  /** Kills the agent processes, e.g. on server exit. Running ones are killed before this first awaits. */
  async close() {
    this.closed = true;
    // Marks the log first: background work the kill ends was lost to the stop, and a restart tells the agent so.
    for (const id of this.live.keys()) this.opts.record(id, { type: "server_stopping" });
    for (const start of this.starts.values()) start.abort();
    const starting = [...this.runtimes.values()];
    this.runtimes.clear();
    this.up.clear();
    for (const { runtime } of this.live.values()) runtime.kill();
    await Promise.all(starting.map(async (s) => (await s.catch(() => undefined))?.kill()));
  }

  /**
   * The folder to load `record` in. A session on this machine follows its space's folder: after the space's folder was
   * changed (the old one may be gone), its transcript is copied to the new one's and that is kept as its own.
   */
  private folderOf(record: SessionRecord, host: string): string {
    const { spaceId } = record;
    let wanted: string | undefined;
    try {
      wanted = host === LOCAL_HOST && spaceId ? this.opts.spaceFolder?.(spaceId) : undefined;
    } catch {
      // The space is gone or its folder isn't allowed: the session keeps the folder it has.
    }
    if (!wanted) return this.resolveFolder(record.cwd, host);
    const cwd = this.resolveFolder(wanted, host);
    if (cwd !== record.cwd) {
      if (this.opts.projectsDir && cliOf(record) === "claude")
        copyTranscript(this.opts.projectsDir, record.id, record.cwd, cwd);
      this.opts.registry.update(record.id, { cwd });
    }
    return cwd;
  }

  private async load(id: string): Promise<LiveSession> {
    let record = this.opts.registry.get(id);
    if (!record) return Promise.reject(new NotFoundError(`no session ${id}`));
    const asleep = this.sleeping.get(id);
    const waking = !!asleep || !!record.asleep;
    // A wake can't start until the agent has finished closing the session.
    await asleep?.closed;
    // Resumed on the host it started on, from that host's transcript.
    const host = record.host ?? LOCAL_HOST;
    const cwd = this.folderOf(record, host);
    record = this.opts.registry.get(id) ?? record;
    const cli = cliOf(record);
    const runtime = await this.ensureRuntime(host, cli);
    // Watchers of a sleeping session (or of its chat shown while loading) stay on it: it starts a
    // new epoch, still asleep until loaded.
    this.sleeping.delete(id);
    const preview = this.previews.get(id);
    this.previews.delete(id);
    // Its watchers see the loaded chat (with its mode and model put back) in one step, not the
    // chat from the log cleared first and the agent's defaults on the way.
    (asleep?.live ?? preview)?.hold();
    const live = asleep
      ? asleep.live.restart(toSession(record, "asleep"))
      : (preview?.restart(toSession(record, "idle")) ?? this.liveSession(toSession(record, "idle")));
    live.hold();
    let tools: ServedTools | undefined;
    try {
      // A new registration each load: the old one, if any, went with its close or its process.
      tools = this.serveTools(runtime, host, () => id);
      // Registered before loading, so the replayed updates reach it.
      this.live.set(id, { live, runtime, tools, host, cli });
      await live.replay(
        async () => {
          const { modes, model, effort } = await runtime.loadSession(
            id,
            cwd,
            record.role && sessionRole(record.role),
            tools,
            this.opts.skillOverrides?.(),
            record.context?.size,
            this.readableOn(host),
          );
          live.setSession({
            ...live.session,
            modes,
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {}),
          });
        },
        chatFromLog(this.opts.history?.(id) ?? []),
        interruptsFromLog(this.opts.history?.(id) ?? []),
        hiddenFromLog(this.opts.history?.(id) ?? []),
      );
      this.opts.record(id, { type: waking ? "session_woken" : "session_loaded" });
      if (record.asleep) this.opts.registry.update(id, { asleep: undefined });
      this.touch(id);
      // The agent restores a mode only from the last prompt, so put back the one we recorded.
      // Sessions from before modes were recorded start in the default.
      await this.startIn(live, runtime, record.mode ?? DEFAULT_MODE);
      // Likewise the model picked in the App, over the role's.
      if (record.model) await this.startOn(live, runtime, record.model);
      if (record.effort) await this.startEffort(live, runtime, record.effort);
      // The process can die while the mode is set (startIn keeps going): then it's already dead.
      if (this.live.get(id)?.live !== live) throw new Error(live.session.error ?? "the agent process died");
      live.release();
      this.recordOffered(live);
      this.shareModels(id, record.host ?? LOCAL_HOST);
      if (asleep) this.setState(live, "idle");
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (this.live.get(id)?.live === live) this.live.delete(id);
      // If the agent did load it, don't leave its Claude process running.
      void runtime
        .closeSession(id)
        .catch(() => undefined)
        .then(() => tools?.dispose());
      // A failed wake leaves it asleep, with the error shown.
      if (waking) {
        // Back to the chat from the log: the failed load cleared it, or replayed only part of it.
        live.restart(toSession(record, "asleep")).showHistory(timedChatFromLog(this.opts.history?.(id) ?? []));
        live.setSession({ ...toSession(record, "asleep"), error: message });
        this.sleeping.set(id, { live, closed: Promise.resolve() });
      } else if (preview) {
        // Its watchers keep the chat from the log, with why it couldn't load; or, waiting for a
        // login, as it was, for the load after the login to take over.
        live.restart(toSession(record, "idle")).showHistory(timedChatFromLog(this.opts.history?.(id) ?? []));
        if (isAuthRequired(e)) this.previews.set(id, live);
        else live.setSession({ ...toSession(record, "dead"), error: message });
      }
      live.release();
      // Recorded after the chat is rebuilt: the session shows this error itself, not in its chat.
      this.opts.record(id, { type: "error", message: `${waking ? "wake" : "load"} failed: ${message}` });
      // Not loadable (e.g. a restart came before the agent wrote its transcript): crashed, not idle, so it shows as
      // broken, takes no more messages silently and can be restarted. A login or an offline host is waited out instead.
      if (!waking && !isAuthRequired(e) && !(e instanceof HostError)) {
        const crash = { at: new Date(this.now()).toISOString() };
        this.dead.set(id, { error: message, crash });
        this.opts.record(id, { type: "session_crashed", reason: message });
        this.emit({ type: "crashed", id, reason: message, running: false, ...(isSessionGone(e) && { gone: true }) });
      } else if (waking && isSessionGone(e)) {
        // Slept before its first turn wrote a transcript: it can never wake, so its space takes a new conversation.
        this.emit({ type: "crashed", id, reason: message, running: false, gone: true });
      }
      throw e;
    }
    this.dead.delete(id);
    this.emit({ type: "ready", id });
    return live;
  }

  /** Records the modes and models the agent offers, to show while it isn't loaded. */
  private recordOffered(live: LiveSession) {
    const { id, modes, model, effort } = live.session;
    const { commands } = live;
    if (modes || model || effort || commands.length)
      this.opts.registry.update(id, { offered: { modes, model, effort, commands } });
  }

  /** A session shown from its log (asleep, or loading), with the slash commands it last had. */
  private shownFromLog(record: SessionRecord, state: SessionState): LiveSession {
    const live = this.liveSession(toSession(record, state));
    live.showHistory(timedChatFromLog(this.opts.history?.(record.id) ?? []));
    const commands = record.offered?.commands;
    if (commands?.length) live.applyUpdate({ sessionUpdate: "available_commands_update", availableCommands: commands });
    return live;
  }

  /** The session's tools, served on `runtime`, for the session `id()` names once it's known. */
  private serveTools(runtime: Runtime, host: string, id: () => string | undefined) {
    const make = this.opts.tools;
    if (!make) return undefined;
    // Claude lists the tools while the session is being created, before it has an id; a tool
    // call can only come after (in a turn), when it has one.
    return runtime.serveTools(
      make(() => {
        const sessionId = id();
        if (!sessionId) throw new Error("the session hasn't started yet");
        return sessionId;
      }, host),
    );
  }

  private emit(e: AgentEvent) {
    for (const listener of this.listeners) {
      try {
        listener(e);
      } catch (err) {
        console.error("agent event listener:", err);
      }
    }
  }

  /** A live session that records its activity under its id. */
  private liveSession(session: AgentSession): LiveSession {
    return new LiveSession(session, (input) => {
      this.opts.record(session.id, input);
      if (input.type === "permission_request") this.emit({ type: "waiting", id: session.id, text: input.title ?? "" });
      if (input.type === "question_request") this.emit({ type: "waiting", id: session.id, text: input.message });
    });
  }

  private loaded(id: string): Loaded {
    if (this.sleeping.has(id)) throw new ConflictError("session is asleep");
    const loaded = this.live.get(id);
    if (!loaded || this.loading.has(id)) throw new ConflictError("session is not loaded");
    return loaded;
  }

  /** Records input to the session now, which keeps it awake. */
  private touch(id: string) {
    this.lastInput.set(id, this.now());
  }

  private setState(live: LiveSession, state: SessionState, error?: string) {
    live.setSession({ ...live.session, state, error });
  }

  private setCurrentMode(live: LiveSession, currentModeId: string) {
    const { modes } = live.session;
    if (modes) live.setSession({ ...live.session, modes: { ...modes, currentModeId } });
  }

  /** What starts the CLI's agent process on `host`. */
  private spawnerOf(host: string, cli: AgentCliId): () => AgentProcess {
    const { command, machine } = this.host(host);
    if (cli === "codex" && host !== LOCAL_HOST && !machine?.codex)
      throw new ConflictError(`Codex runs on this machine and on ones with the Meatspace client, not on ${host}`);
    if (machine) return () => machine.spawn(cli);
    const chosen = cli === "claude" ? command : this.opts.codex?.command;
    if (!chosen) throw new ConflictError(`nothing starts ${AGENT_CLIS[cli]} on ${host}`);
    return () => spawnAgent(chosen);
  }

  /** What the agent CLIs on another machine keep there about their sessions; HostError if it has no client to ask. */
  recordsOn(host: string): MachineRecords {
    const records = this.hosts.get(host)?.machine?.records;
    if (!records) throw new HostError(`what ran in the background is only known on ${host}`);
    return records;
  }

  /** Fails (HostError) while the host's client isn't connected: what's sent then would wait there unseen. */
  private refuseDisconnected(host: string) {
    if (this.hosts.get(host)?.machine?.connected() === false) throw new HostError(`${host}'s client isn't connected`);
  }

  /**
   * The host's client connected or went. Its agent process goes on without it, so its sessions stay as they are and
   * are only offline; `host_up` follows once they can take messages again.
   */
  async machineChanged(host: string) {
    const { machine } = this.host(host);
    if (!machine) return;
    if (!machine.connected()) {
      this.clientGone.set(host, machine.error?.() ?? `${host}'s client isn't connected`);
      return;
    }
    if (this.isUp(host)) return;
    const running = CLIS.flatMap((cli) => this.runtimes.get(runtimeKey(host, cli)) ?? []);
    // One that ended meanwhile has crashed by then, or lost its sessions (see onExit).
    for (const runtime of running) await (await runtime.catch(() => undefined))?.settled();
    // It may have gone again meanwhile.
    if (!this.hosts.get(host)?.machine?.connected()) return;
    this.clientGone.delete(host);
    if (!this.hasRuntime(host)) return this.reach(host);
    this.emit({ type: "host_up", host });
  }

  /**
   * The host's agent process for `cli`, started if it isn't running. A start that fails is tried again next
   * time.
   */
  private ensureRuntime(host: string, cli: AgentCliId = "claude"): Promise<Runtime> {
    // A machine that connects now, say, would have its sessions loaded only to be killed.
    if (this.closed) return Promise.reject(new HostError("Meatspace is stopping"));
    try {
      this.refuseDisconnected(host);
    } catch (e) {
      this.clientGone.set(host, (e as Error).message);
      return Promise.reject(e);
    }
    const key = runtimeKey(host, cli);
    const running = this.runtimes.get(key);
    if (running) return running;
    const spawn = this.spawnerOf(host, cli);
    const driver = this.cliOn(host, cli);
    const start = new AbortController();
    this.starts.set(key, start);
    const started: Promise<Runtime> = Runtime.start(
      spawn,
      {
        // Each process can only reach the sessions it hosts.
        update: ({ sessionId, update }) => this.onUpdate(host, cli, sessionId, update),
        requestPermission: (request, signal) => {
          const live = this.liveOn(host, cli, request.sessionId);
          return live
            ? live.requestPermission(request, signal)
            : Promise.resolve({ outcome: { outcome: "cancelled" } });
        },
        createElicitation: (request, signal) => {
          // Only form questions tied to a session we have loaded.
          const form = acp.CreateElicitationRequest.isForm(request) && "sessionId" in request ? request : undefined;
          const live = form && this.liveOn(host, cli, form.sessionId);
          return form && live ? live.askQuestion(form, signal) : Promise.resolve({ action: "cancel" });
        },
        exit: (exit) => this.onExit(host, cli, started, exit),
      },
      driver,
      start.signal,
    )
      .finally(() => {
        if (this.starts.get(key) === start) this.starts.delete(key);
      })
      .then(
        (runtime) => {
          // Stopped while it started (its host removed): it's no longer the host's.
          if (this.runtimes.get(key) !== started) {
            runtime.kill();
            throw new HostError(`host ${host} was removed`);
          }
          this.startErrors.delete(key);
          this.up.add(key);
          this.emit({ type: "host_up", host });
          return runtime;
        },
        (e: Error) => {
          if (this.runtimes.get(key) === started) this.runtimes.delete(key);
          // Unless the host was removed meanwhile.
          if (this.hosts.has(host)) this.startErrors.set(key, e.message);
          throw new HostError(`couldn't start the agent on host ${host}: ${e.message}`);
        },
      );
    this.runtimes.set(key, started);
    return started;
  }

  /** The loaded session `id`, if it's on `host` and runs on `cli`. */
  private liveOn(host: string, cli: AgentCliId, id: string): LiveSession | undefined {
    const loaded = this.live.get(id);
    return loaded?.host === host && loaded.cli === cli ? loaded.live : undefined;
  }

  private onUpdate(host: string, cli: AgentCliId, sessionId: string, update: acp.SessionUpdate) {
    const live = this.liveOn(host, cli, sessionId);
    if (!live) return;
    if (!live.isReplaying && isCompacted(update) && this.cliFor(cli).needsContext) {
      const text = this.opts.context?.compacted(sessionId);
      if (text) void this.addContext(sessionId, text);
    }
    // Replayed history was logged when it happened.
    const activity = live.isReplaying ? undefined : activityOf(update, !!live.session.modes, (t) => live.toolTitle(t));
    if (activity) this.opts.record(sessionId, activity);
    if (activity?.type === "background_task") this.trackBackground(live, sessionId, activity);
    if (!live.isReplaying) this.trackSubagents(live, sessionId, update);
    if (update.sessionUpdate === "session_info_update" && update.title) {
      this.opts.registry.update(sessionId, { title: update.title });
      live.setSession({ ...live.session, title: update.title });
    }
    // How full its context window is, kept so it shows after a reload or while asleep.
    if (update.sessionUpdate === "usage_update") {
      const context = { used: update.used, size: update.size };
      this.opts.registry.update(sessionId, { context });
      live.setSession({ ...live.session, context });
    }
    // The agent changed mode itself (e.g. leaving plan mode) or ran ours as another.
    // Only once the session has its modes: a replayed update mustn't overwrite the recorded mode.
    if (update.sessionUpdate === "current_mode_update" && live.session.modes) {
      this.setCurrentMode(live, update.currentModeId);
      this.opts.registry.update(sessionId, { mode: update.currentModeId });
    }
    // Likewise the model, e.g. a /model inside the agent; recorded so a reload keeps it.
    if (update.sessionUpdate === "config_option_update" && live.session.model) {
      const model = modelOf(update.configOptions);
      // While a fast turn has it low, what the agent reports isn't the session's own.
      const lowered = this.live.get(sessionId)?.lowered;
      const effort = lowered ? live.session.effort : effortOf(update.configOptions);
      if (model) {
        live.setSession({ ...live.session, model, effort });
        this.opts.registry.update(sessionId, { model: model.current, ...(effort && { effort: effort.current }) });
      }
    }
    live.applyUpdate(update);
    // The agent reports its commands after it starts, so recording them only when it starts (or sleeps) could miss
    // them: a restart before then would show no `/` menu for the session until it loaded.
    if (update.sessionUpdate === "available_commands_update" && !live.isReplaying) this.recordOffered(live);
    if (!live.isReplaying) this.onAutonomousTurn(sessionId, live, update);
  }

  /** The ids of each loaded session's running background tasks: it's idle but waiting on them, and mustn't sleep. */
  private readonly background = new Map<string, Set<string>>();

  /** What each running task is (for the chat's list), by session and task id. */
  private readonly backgroundInfo = new Map<string, Map<string, { type?: string; description?: string }>>();

  private trackBackground(
    live: LiveSession,
    id: string,
    t: { taskId: string; state: string; taskType?: string; description?: string },
  ) {
    const tasks = this.background.get(id) ?? new Set<string>();
    const info = this.backgroundInfo.get(id) ?? new Map();
    if (t.state === "running") {
      tasks.add(t.taskId);
      info.set(t.taskId, { type: t.taskType, description: t.description });
    } else {
      tasks.delete(t.taskId);
      info.delete(t.taskId);
    }
    this.background.set(id, tasks);
    this.backgroundInfo.set(id, info);
    const work = [...tasks].map((taskId) => ({ id: taskId, ...info.get(taskId) }));
    if ((live.session.background ?? 0) !== tasks.size || t.state === "running") {
      live.setSession({
        ...live.session,
        background: tasks.size || undefined,
        backgroundWork: work.length ? work : undefined,
      });
    }
  }

  /** The running background subagents of each loaded session (task id to description), see ./async-tasks.ts. */
  private readonly subagents = new Map<
    string,
    { running: Map<string, string>; seen: Set<string>; titles: Map<string, string>; agents: Map<string, string> }
  >();

  /** Background subagents are background tasks like the adapter's, though it reports neither their start nor their end. */
  private trackSubagents(live: LiveSession, id: string, update: acp.SessionUpdate) {
    const tracked = this.subagents.get(id) ?? {
      running: new Map<string, string>(),
      seen: new Set<string>(),
      titles: new Map<string, string>(),
      agents: new Map<string, string>(),
    };
    const { running, seen, titles } = tracked;
    const changes: BackgroundTask[] = [];
    const call = update as { toolCallId?: string; title?: string | null };
    if (call.toolCallId && call.title && call.title !== "Task") titles.set(call.toolCallId, call.title);
    const launch = backgroundSubagentOf(update) ?? this.backgroundAgentLaunch(update, tracked);
    // A launch call keeps getting updates after its subagent ended; they mustn't start it again.
    if (launch?.state === "running" && !seen.has(launch.taskId)) {
      seen.add(launch.taskId);
      running.set(launch.taskId, launch.description ?? "");
      changes.push(launch);
    } else if (launch?.state === "failed" && running.delete(launch.taskId)) changes.push(launch);
    const chunk =
      update.sessionUpdate === "user_message_chunk" && update.content.type === "text" ? update.content.text : "";
    const ended = [...finishedSubagents(update, running), ...endedSubagentIds(chunk).filter((id) => running.has(id))];
    for (const taskId of new Set(ended)) {
      running.delete(taskId);
      changes.push({ type: "background_task", taskId, state: "completed" });
    }
    // A shell or Monitor that ended on its own (a Monitor by its timeout) may get no update from the adapter.
    for (const taskId of endedTaskIds(chunk)) {
      if (this.background.get(id)?.has(taskId)) changes.push({ type: "background_task", taskId, state: "completed" });
    }
    if (changes.length) this.subagents.set(id, tracked);
    for (const change of changes) {
      this.opts.record(id, change);
      this.trackBackground(live, id, change);
    }
  }

  /**
   * The ACP updates may not say that a subagent ended (its notice is attached to a turn, or the turn that takes its
   * report names it differently), so at the end of a turn the transcript, which always has the notice, settles it.
   */
  private reapEnded(live: LiveSession, id: string) {
    const open = [...new Set([...(this.subagents.get(id)?.running.keys() ?? []), ...(this.background.get(id) ?? [])])];
    if (!open.length) return;
    // Another host's transcripts are there; a file here by its id would be someone else's.
    if (!isRemote(live.session)) {
      if (this.opts.transcript) this.endTasks(live, id, endedAmong(open, this.opts.transcript(id)).ended);
      return;
    }
    // A machine that can't say now is asked again at the next turn's end, or by the sleep check.
    void this.hosts
      .get(live.session.host as string)
      ?.machine?.records.endedTasks(id, open)
      .then(
        ({ ended }) => {
          if (this.loadedLive(id) === live) this.endTasks(live, id, ended);
        },
        () => undefined,
      );
  }

  /** Ends those of the session's open background tasks that are among `ended`. */
  private endTasks(live: LiveSession, id: string, ended: readonly string[]) {
    const running = this.subagents.get(id)?.running;
    const open = this.background.get(id);
    for (const taskId of new Set(ended)) {
      if (!running?.delete(taskId) && !open?.has(taskId)) continue;
      const change: BackgroundTask = { type: "background_task", taskId, state: "completed" };
      this.opts.record(id, change);
      this.trackBackground(live, id, change);
    }
  }

  /** The launch (or resumption, by SendMessage) of an agent Claude Code runs in the background, if the update is its result. */
  private backgroundAgentLaunch(
    update: acp.SessionUpdate,
    { titles, agents }: { titles: Map<string, string>; agents: Map<string, string> },
  ): BackgroundTask | undefined {
    const agent = backgroundAgentOf(update);
    const taskId = (update as { toolCallId?: string }).toolCallId;
    if (!agent || !taskId) return undefined;
    const description = agent.resumed ? agents.get(agent.agentId) : titles.get(taskId);
    if (!description) return undefined;
    agents.set(agent.agentId, description);
    return { type: "background_task", taskId, state: "running", taskType: SUBAGENT_TASK_TYPE, description };
  }

  /** A turn Claude Code starts by itself runs the session like a prompt's, and gives the space new updates. */
  private onAutonomousTurn(id: string, live: LiveSession, update: acp.SessionUpdate) {
    const driver = this.cliFor(this.live.get(id)?.cli ?? "claude");
    const change = driver.turnChange(update, live.autonomousTask);
    if (!change) {
      if (live.autonomousTask && WORK_UPDATES.has(update.sessionUpdate)) live.autonomousWorked = true;
      return;
    }
    if (change.type === "start") {
      if (live.session.state !== "idle" || !this.mayTakeTurn(live)) return;
      live.autonomousTask = change.taskId;
      live.autonomousWorked = false;
      // Logged so that a restart cutting the turn off is noticed (it has no prompt in the log); its end closes it.
      this.opts.record(id, { type: "background_task", taskId: change.taskId, state: "running", taskType: "turn" });
      this.touch(id);
      this.setState(live, "running");
      this.emit({ type: "turn_start", id });
      // Only Claude Code reports turns that never run; with no hook, a briefing is put into the turn here.
      if (!driver.needsContext) return this.endIfBare(id, live, change.taskId);
      void this.autonomousBriefing(id).then((text) => {
        if (text) return this.addContext(id, text);
      });
      return;
    }
    this.endAutonomousTurn(id, live, change.failed ? "error: the turn Claude Code started failed" : "end_turn");
  }

  /**
   * The adapter reports a turn for a "stopped" notice written on load (background work a restart killed), though Claude
   * Code runs no model turn for it, so nothing ever ends it and the session stays running, its inbox undelivered. Its
   * start update looks like a real turn's, whatever its description, but a real turn shows work within moments: one
   * that shows none after the grace is that bare notice, and ends here, whatever made the session load.
   */
  private endIfBare(id: string, live: LiveSession, taskId: string) {
    setTimeout(() => {
      if (live.autonomousTask !== taskId || live.autonomousWorked) return;
      this.opts.record(id, { type: "background_task", taskId, state: "completed" });
      this.endAutonomousTurn(id, live, "end_turn");
    }, this.opts.autonomousGraceMs ?? AUTONOMOUS_GRACE_MS).unref();
  }

  private endAutonomousTurn(id: string, live: LiveSession, stopReason: string) {
    live.autonomousTask = undefined;
    live.hookTurn = false;
    if (live.session.state !== "running") return;
    if (stopReason.startsWith("error")) this.noteSelfTurnFailed(id, live);
    // A bare notice (no work) isn't a turn since the cut-off.
    else if (live.autonomousWorked) this.clearLimitCutOff(id);
    this.touch(id);
    this.reapEnded(live, id);
    const ended = live.endTurn(stopReason);
    this.setState(live, "idle");
    this.emit({ type: "turn_end", id, stopReason, fromUser: false, update: true, ...ended });
  }

  /**
   * The session's machine restarted and took its agent along, as a restart of this server does to every session: it
   * isn't loaded any more, and shows its chat from the log until it is. The log says so, for its resume (./resume.ts).
   */
  private unloadLost(id: string, live: LiveSession) {
    this.opts.record(id, { type: "server_stopping" });
    this.live.delete(id);
    this.lastInput.delete(id);
    this.background.delete(id);
    this.backgroundInfo.delete(id);
    this.subagents.delete(id);
    const record = this.opts.registry.get(id);
    if (!record) return;
    live.restart(toSession(record, "idle")).showHistory(timedChatFromLog(this.opts.history?.(id) ?? []));
    this.previews.set(id, live);
  }

  /**
   * A host's process died, or the connection to it dropped: every session it hosted is dead until
   * reopened, which starts a new one. Streams already open stay on the dead epoch; a wake (restart)
   * reloads it.
   */
  private onExit(host: string, cli: AgentCliId, runtime: Promise<Runtime>, { reason, status, lost }: AgentExit) {
    // Only one process per CLI runs on a host at a time, so every one of its sessions there was on this one.
    const key = runtimeKey(host, cli);
    if (this.runtimes.get(key) !== runtime) return;
    this.runtimes.delete(key);
    this.up.delete(key);
    const crash = { at: new Date(this.now()).toISOString() };
    const crashed: AgentEvent[] = [];
    for (const [id, loaded] of this.live) {
      if (loaded.host !== host || loaded.cli !== cli) continue;
      if (lost) {
        void loaded.tools?.dispose();
        this.unloadLost(id, loaded.live);
        crashed.push({ type: "cut_off", id });
        continue;
      }
      crashed.push(this.markCrashed(id, loaded, reason, crash));
      void status.then((exit) => this.addExitStatus(id, crash, exit));
    }
    for (const e of crashed) this.emit(e);
  }

  /** One session's own process died, while the one that hosts it goes on with the others. */
  private async crash(id: string, loaded: Loaded, reason: string) {
    // First what the adapter may still hold of it, or a wake could be given that.
    await loaded.runtime.closeSession(id).catch(() => undefined);
    // It was closed meanwhile, or crashed with the adapter.
    if (this.live.get(id) !== loaded) return;
    this.emit(this.markCrashed(id, loaded, reason, { at: new Date(this.now()).toISOString() }));
  }

  /** Makes a loaded session dead, until it's reopened; gives the event to emit. */
  private markCrashed(id: string, { live, tools }: Loaded, reason: string, crash: { at: string }): AgentEvent {
    void tools?.dispose();
    const running = live.session.state === "running";
    this.opts.record(id, { type: "session_crashed", reason });
    live.clear();
    // Its modes went with the process; a reload gets them again.
    live.setSession({
      ...live.session,
      state: "dead",
      error: reason,
      crash,
      modes: undefined,
      model: undefined,
      background: undefined,
      backgroundWork: undefined,
    });
    this.dead.set(id, { error: reason, crash });
    this.lastInput.delete(id);
    this.background.delete(id);
    this.backgroundInfo.delete(id);
    this.subagents.delete(id);
    this.live.delete(id);
    return { type: "crashed", id, reason, running };
  }

  /**
   * Adds how the process exited to a session's crash, if it's still dead from that crash. Only the
   * session as listed gets it: its stream's epoch ended with the crash.
   */
  private addExitStatus(id: string, crash: { at: string }, exit: ExitStatus) {
    const dead = this.dead.get(id);
    if (dead?.crash === crash) this.dead.set(id, { ...dead, crash: { ...crash, ...exit } });
  }
}

/** A turn that failed because the agent CLI's login expired, to run again after a login. */
type LoginRetry = NonNullable<NonNullable<SessionRecord["loginWait"]>["retry"]>;
const textOf = (prompt: acp.ContentBlock[]) =>
  prompt.map((b) => (b.type === "text" && !b.text.startsWith(CONTEXT_MARK) ? b.text : "")).join("");

const contextBlock = (text: string): acp.ContentBlock => ({ type: "text", text: `${CONTEXT_MARK}${text}` });

const CLIS = Object.keys(AGENT_CLIS) as AgentCliId[];

const cliOf = (record: { cli?: AgentCliId | undefined }): AgentCliId => record.cli ?? "claude";

/** A host's agent process for Claude Code goes by the host's name; other CLIs' beside it. */
const runtimeKey = (host: string, cli: AgentCliId) => (cli === "claude" ? host : `${host}/${cli}`);

const isCompacted = (update: { sessionUpdate: string; status?: unknown }) =>
  update.sessionUpdate === "compaction_update" && update.status === "completed";

type Loaded = {
  live: LiveSession;
  runtime: Runtime;
  tools?: ServedTools | undefined;
  host: string;
  cli: AgentCliId;
  /** Context no prompt has taken yet. */
  context?: string | undefined;
  /** The agent is on low effort for a fast turn, not on the session's own. */
  lowered?: boolean;
  /** Stop was pressed since a turn that lowers or restores it began. */
  stopped?: boolean;
};

/**
 * The API's view of a record: the role's id and version, not its settings. The recorded mode, model
 * and sleep are internal (the live session has the real mode and model, and `state` says it's asleep).
 */
function toSession(
  {
    role,
    mode,
    model,
    effort,
    asleep: _,
    offered,
    loginWait: __,
    limit: ___,
    limitResumedAt: ____,
    ...record
  }: SessionRecord,
  state: SessionState,
): AgentSession {
  // What the agent last offered, with the mode and model picked for it since.
  const modes = offered?.modes && { ...offered.modes, currentModeId: mode ?? offered.modes.currentModeId };
  const models = offered?.model && { ...offered.model, current: model ?? offered.model.current };
  const efforts = offered?.effort && { ...offered.effort, current: effort ?? offered.effort.current };
  return {
    ...record,
    state,
    ...(role ? { role: { id: role.id, version: role.version } } : {}),
    ...(modes ? { modes } : {}),
    ...(models ? { model: models } : {}),
    ...(efforts ? { effort: efforts } : {}),
  };
}

/** The role a session runs as, from its record. */
const sessionRole = ({ id, settings }: NonNullable<SessionRecord["role"]>): SessionRole => ({ id, ...settings });

/** A role as a session keeps it: its id and version, and its settings as they were then. */
const roleRecord = <R extends { id: string; version: string }>({ id, version, ...settings }: R) => ({
  id,
  version,
  settings,
});

const titleOf = (role: { name: string } | undefined, folder: string) =>
  role ? `${role.name} · ${basename(folder)}` : basename(folder);
