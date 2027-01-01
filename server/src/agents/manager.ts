import { createHash, randomUUID } from "node:crypto";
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
  modelOf,
  type QuestionAnswer,
  type ReplySettings,
  type SessionState,
  type SkillOverrides,
} from "@meatspace/shared";
import type { z } from "zod";
import type { ActivityInput, EventRef, RecordActivity } from "../activity/log";
import { type ToldFormat, toldKey, UNTOLD } from "../chain/reply-format";
import type { Following } from "../flows/context";
import type { HostWork } from "../hosts/work";
import type { MachineRecords } from "../machines/work-api";
import type { RoleStore } from "../roles/store";
import { activityOf } from "./activity";
import { type BackgroundTask, backgroundTaskOf, endedAmong, wakeupOf } from "./async-tasks";
import { saveAttachment } from "./attachments";
import { claudeCli } from "./cli/claude";
import { type AgentCli, CONTEXT_MARK } from "./cli/cli";
import type { Held, HeldTurns } from "./held";
import {
  chatFromLog,
  compactedInTurn,
  interruptsFromLog,
  lastTurnFromLog,
  repliesFromLog,
  timedChatFromLog,
} from "./history";
import { HolderClient, type ToolsHandler } from "./holder/client";
import type { Once } from "./holder/current-call";
import { Holder } from "./holder/holder";
import { type AgentCommand, type AgentProcess, spawnAgent } from "./holder/process";
import type { AgentRequest, ExitStatus, RequestAnswer, SessionEvent, Snapshot } from "./holder/protocol";
import type { Waiting } from "./holder-update";
import { CLIS, HostAgents } from "./host-agents";
import { HostError } from "./host-exec";
import { type AgentsApart, type Host, localHost } from "./hosts";
import { isLimitMessage, limitError, notBeforeFor } from "./limit";
import { type Loaded, ManagedSession, type PreparedBriefing } from "./managed-session";
import { DEFAULT_MODE } from "./modes";
import { hostOf, isMeatspaceHost, isRemote, meatspaceHost, RateLimit, storedHost } from "./off-machine";
import { rebuild } from "./rebuild";
import { FolderError, type Registry, SessionRecord } from "./registry";
import {
  type AgentExit,
  type PromptEnd,
  Runtime,
  type RuntimeHandlers,
  type SessionRole,
  type SteerEnd,
} from "./runtime";
import { LiveSession, type TurnEnd } from "./session";
import { withFreshModels } from "./shared-models";
import { lastLogged, neverSent, openSteers, readyIn, type SteerSent, showAsLogged, untoldEnd } from "./take-over";
import { withToolName } from "./toolName";
import { copyTranscript } from "./transcripts";
import { type OwnTurn, type PromptedFor, type PromptedTurn, type RepliesTo, TurnTracker } from "./turn";
import { pendingWakeup } from "./wakeups";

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
/** A permission mode or model the agent doesn't offer, or refused. */
export class SessionOptionError extends Error {}

/** Where a session goes when it can't get the mode it should start in: the agent asks first. */
const SAFE_MODE = "default";
/** Why a message from another Meatspace waits: it shows on the space's queue. */
const CANT_HOLD =
  "it's from another Meatspace, and this agent can't be held to only asking you here (it's on another machine, has hooks switched off or has background work): Send now gives it the message to act on";

export class CannotHoldError extends ConflictError {}

const AUTONOMOUS_GRACE_MS = 60_000;
/** How long after the time an agent has itself woken at its process stays, for the turn to begin. */
const WAKEUP_GRACE_MS = 5 * 60_000;
/** How long a turn that Claude Code starts by itself waits for its briefing's summary; then it goes on without. */
const SUMMARY_WAIT_MS = 2 * 60_000;
/** How long closing every session may take before what runs them is ended all the same. */
const CLOSE_ALL_MS = 10_000;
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
  /**
   * What runs this machine's agents, if it's a process of its own: they go on when this one stops, and the next one gets
   * them back at `goOn`. Left out, they're run here with `command`, and end with this process.
   */
  holder?: AgentsApart;
  /** The CLI new spaces on a host start on, which is the one tried first to reach it; Claude if left out. */
  defaultCli?: (host: string) => AgentCliId;
  /** The format the user has chat replies in; left out by tests: today's. */
  replySettings?: () => ReplySettings;
  /** Who an address a session's call names is, for its permission card. */
  nameOf?: (session: AgentSession, address: string) => string | undefined;
  /** What a CLI without our hooks is given with a prompt instead (see ../chain/context.ts). */
  context?: {
    /** The news and workflow instructions that go with `prompt`. */
    prompt(sessionId: string, prompt: string): string | undefined;
    /** What it's told again after a compaction. */
    compacted(sessionId: string): string | undefined;
  };
  /** Hears which tool calls were open on `host` when its holder was attached to. */
  holderAttached?(host: string, openCalls: string[]): void;
  /** Other hosts agents can run on, by name (see ./hosts.ts). */
  hosts?: Readonly<Record<string, Host>>;
  /** Where everything the sessions do is recorded (the activity log). */
  record: RecordActivity;
  /**
   * Runs `handle`, which handles something the agent said, so that all it records for the session is written at once,
   * with the event it came from; gives whether it could be. Left out, it's only run.
   */
  handling?: (sessionId: string, event: EventRef, handle: () => void) => boolean;
  /** Whether the session's log waits for the rest of a message. */
  messageOpen?: (sessionId: string) => boolean;
  /** What holds a session to only asking (see ./held.ts). Left out, none can be. */
  held?: HeldTurns;
  /** A session's logged activity, to show its chat while it's asleep (see ./history.ts). Empty if left out. */
  history?: (sessionId: string) => readonly ActivityEvent[];
  /** The clock idle time is measured by, in ms; tests pass a fake one. */
  now?: () => number;
  /** The text of a session's Claude transcript ("" if none): the complete record of which background work ended, read when a turn ends. */
  notices?: (sessionId: string) => Promise<string>;
  /** How long a turn Claude Code started may show no work before it counts as a bare notice and ends (default 60 s). */
  autonomousGraceMs?: number;
  /** Whether a turn the usage limit cuts off is marked, to be resumed after the reset (see ./limit.ts). */
  resumeAfterLimit?: () => boolean;
  /** The MCP tools each session on `host` gets, acting as the session `sessionId()` names (see ../chain/tools.ts). None if left out. */
  tools?: (sessionId: () => string, host: string, spaceId?: string) => ToolsHandler;
  /** What goes on top of a prompt to the session (see ../chain/briefings.ts). None if left out. */
  brief?: (sessionId: string, opts?: { plain?: boolean }) => Promise<Briefing | undefined>;
  /** Whether briefings are written ahead on their own, as changes land (default: yes). Tests that count summaries turn it off. */
  briefAhead?: boolean;
  /** The server started on hold (see startHold): turns that waited for a login then don't run, and agents are told of it. */
  onHold?: boolean | undefined;
  /** When the hold before this start began: a turn cut off before it goes on with a word of warning. */
  heldSince?: string | undefined;
  /** How long a turn Claude Code starts by itself waits for its briefing's summary (default: 2 minutes). */
  summaryWaitMs?: number;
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
 * called if the prompt is refused). `withdrawn`: whether it may no longer be given, so another has to be written.
 */
export type Briefing = { text?: string; withdrawn?(): boolean; accept(): void };

/** What a turn or message is about: a request on the tracker, if any, and in a line what started it. `fromHost`: the other machine whose agent sent it. */
export type TurnAbout = { request?: string | undefined; title?: string | undefined; fromHost?: string | undefined };

/** An agent that was to be woken at `at`, as it had asked, and won't be. */
export type LostWakeup = { id: string; at: string };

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
  /** The login is back for a session that never started: a new one is to replace it. */
  | { type: "login_restored_unstarted"; id: string }
  /** `about`: what it's about; without it (the user wrote), it goes on with what its space was on. */
  | { type: "turn_start"; id: string; about?: TurnAbout | undefined }
  /** Something went into the turn that's running; `about` as for `turn_start`. */
  | { type: "steered"; id: string; about?: TurnAbout | undefined }
  /** Whether what a server before this one sent into the turn was `taken`: until now nobody knew. `entry`: the inbox entry it was. */
  | {
      type: "steer_known";
      id: string;
      taken: boolean;
      entry?: string | undefined;
      text: string;
      wrote?: string | undefined;
      conversation?: boolean | undefined;
    }
  /** `quiet`: it ended on a reply flagged as not news. */
  | ({ type: "turn_end"; id: string; stopReason: string; fromUser: boolean; update: boolean } & TurnEnd)
  /**
   * The user wrote to it, or answered its question: `text` as they did. `waiting`: the message only waits for it so
   * far, and there's another event once it's delivered.
   */
  | { type: "user_message"; id: string; text: string; waiting?: true }
  /** The agent asked the user something: a permission request (its tool call's title) or a question. */
  | { type: "waiting"; id: string; text: string; form?: true }
  /** The user stopped it, whether it was in a turn or not. */
  | { type: "stopped"; id: string }
  | { type: "crashed"; id: string; reason: string; running: boolean; gone?: true }
  /** It was asked to go on, but its conversation didn't come with it (see handover/): a new one is to replace it. */
  | { type: "lost"; id: string }
  /**
   * What ran it ended, and its agent with it: it's loaded again by the next prompt. `fromLastRun`: the server before
   * this one left it running, and it's known only now that it didn't go on.
   */
  | { type: "cut_off"; id: string; fromLastRun?: true }
  /** Its agent went on without a server, and this one has taken it over. */
  | { type: "went_on"; id: string }
  /** The user ended it: it's gone from the registry; `session` is how it was. */
  /** `replacedBy`: a new session took over from it (a space's new conversation), with its inbox and followers. */
  | { type: "ended"; id: string; session: AgentSession; replacedBy?: string };

/** What of a session's record depends on the machine it's on. */
export const SessionPlace = SessionRecord.pick({
  host: true,
  cwd: true,
  mode: true,
  model: true,
  effort: true,
  handover: true,
  asleep: true,
  offered: true,
});
export type SessionPlace = z.infer<typeof SessionPlace>;

/**
 * Agent sessions: the registry of known ones, the loaded ones, and the agent processes that host
 * them, one shared process per host. Nothing starts until a session is created or opened there,
 * or until `checkHosts` tries the host; then its process stays up.
 */
export class AgentManager {
  /** The hosts agents can run on, each with what runs its agents. */
  private readonly hosts: Map<string, HostAgents>;
  /** Resolves at `goOn`: agents that went on without a server are taken over only after it, whichever machine they're on. */
  private readonly going = new Going();
  /** While something an agent said is handled: the events to emit once it's in the log. */
  private held: AgentEvent[] | undefined;
  private closed = false;
  private stopping = false;
  /** What's known of each session that was loaded, shown or prompted since the start, by id, until it's ended. */
  private readonly sessions = new Map<string, ManagedSession>();
  /** The spaces being moved to another machine, each with its name: their agents don't start or load meanwhile. */
  private readonly moving = new Map<string, { host: string; doing: string }>();
  private readonly now: () => number;
  private readonly listeners = new Set<(e: AgentEvent) => void>();
  constructor(private readonly opts: AgentManagerOptions) {
    this.now = opts.now ?? Date.now;
    const local = new HostAgents(meatspaceHost(), localHost(opts.command, opts.roots), opts.holder);
    this.hosts = new Map([
      ...Object.entries(opts.hosts ?? {}).map(
        ([name, host]) => [name, new HostAgents(name, host, host.machine?.holder)] as const,
      ),
      [meatspaceHost(), local],
    ]);
    this.holdLeft();
    this.heldRetries = new Map(opts.onHold ? this.turnsWaitingForLogin().map((id) => [id, false]) : []);
  }

  /** What's known of the session, from now on if it's the first time. */
  private managed(id: string): ManagedSession {
    const s = this.sessions.get(id) ?? new ManagedSession(id);
    this.sessions.set(id, s);
    return s;
  }

  /** The sessions that are loaded, or loading. */
  private allLoaded(): { s: ManagedSession; loaded: Loaded }[] {
    return [...this.sessions.values()].flatMap((s) => (s.loaded ? [{ s, loaded: s.loaded }] : []));
  }

  /** The hosts agents can run on, by name; the local one first. */
  hostNames(): string[] {
    return [meatspaceHost(), ...[...this.hosts.keys()].filter((h) => !isMeatspaceHost(h))];
  }

  /** Each host, local first: its allowed folders, whether its agent process is up, and why it last failed to start. */
  hostInfo(): HostInfo[] {
    return this.hostNames().map((name) => {
      const { error, isUp, host } = this.agentsOn(name);
      const { roots, command, prefix, machine, sitesAddress, maySleep, wakeCommand, sleepCommand } = host;
      return {
        name,
        roots: [...roots],
        // This machine's agent command is Meatspace's own.
        ...(!isMeatspaceHost(name) && command && { command: [command.command, ...command.args] }),
        ...(machine && { client: true }),
        ...(prefix?.length && { prefix: [...prefix] }),
        ...(sitesAddress && { sitesAddress }),
        ...(maySleep && { maySleep }),
        ...(wakeCommand && { wakeCommand: [...wakeCommand] }),
        ...(sleepCommand && { sleepCommand: [...sleepCommand] }),
        ...(machine?.asleep?.() && { asleep: true }),
        connected: isUp && !machine?.asleep?.(),
        ...(error ? { error } : {}),
      };
    });
  }

  /** The folders agents on this machine may work in from now on. */
  setLocalRoots(roots: readonly string[]) {
    this.agentsOn(meatspaceHost()).host = localHost(this.opts.command, roots);
  }

  /**
   * Adds another host, or changes one. Its folders and prefix apply from now on; its command the
   * next time its agent process starts.
   */
  setHost(name: string, host: Host) {
    if (isMeatspaceHost(name)) throw new ConflictError(`${name} is this machine`);
    const known = this.hosts.get(name);
    const own = host.machine?.holder;
    if (!known) return void this.hosts.set(name, new HostAgents(name, host, own));
    const before = known.host;
    known.host = host;
    // Reached another way now, which the processes there aren't: their sessions go on in new ones.
    if (!before.machine === !host.machine && known.own === own) return;
    this.stopRuntime(known, true);
    known.letGo();
    known.own = own;
    // One with a client is asked first (machineChanged).
    if (!host.machine) void this.cutOffHeld(known);
  }

  /** Fails if a session is on the host. */
  checkUnused(name: string) {
    if (this.opts.registry.list().some((r) => hostOf(r) === name))
      throw new ConflictError(`agent sessions are on ${name}`);
  }

  /** Removes another host, stopping its agent process; refused while a session is on it. */
  removeHost(name: string) {
    if (isMeatspaceHost(name)) throw new ConflictError(`${name} is this machine`);
    const agents = this.agentsOn(name);
    this.checkUnused(name);
    this.stopRuntime(agents);
    agents.letGo();
    this.hosts.delete(name);
    // Its open tool calls are over.
    this.opts.holderAttached?.(name, []);
  }

  /**
   * Kills the host's agent process, if it has one, its sessions crashing as if it had died (a killed
   * process reports no exit of its own), and forgets why it last failed. With `lost` they aren't crashed: they're
   * loaded again when they're used, and a turn that was cut off is resumed.
   */
  private stopRuntime(agents: HostAgents, lost = false) {
    agents.clientGone = undefined;
    for (const cli of CLIS) {
      const of = agents.cli(cli);
      of.startError = undefined;
      of.start?.abort();
      const running = of.runtime;
      of.process = undefined;
      if (!running) continue;
      this.onExit(agents, cli, running, {
        reason: `machine ${agents.name} was removed`,
        status: Promise.resolve({}),
        lost,
      });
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
    const s = this.sessions.get(id);
    return (s?.loaded?.live ?? s?.asleep?.live)?.lastAgentText();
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
    const offline = this.offline(hostOf(session)) || !!this.sessions.get(id)?.held;
    const loginRequired = this.waitsForLogin(id);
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
    const back = this.waitingForLogin().filter((r) => hostOf(r) === host && cliOf(r) === cli);
    if (!back.length) return;
    for (const { id, loginWait } of back) if (loginWait?.unstarted) this.emit({ type: "login_restored_unstarted", id });
    // On hold, turns from before it wait for the start after it, but the user can write to those agents.
    const waiting = back.filter(({ id, loginWait }) => !loginWait?.unstarted && !this.heldRetries.has(id));
    for (const { id } of back) if (this.heldRetries.has(id)) this.heldRetries.set(id, true);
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
    const s = this.managed(id);
    const { loaded } = s;
    if (loaded?.live.session.state === "idle") {
      // The turn that failed never got its context through, so it's all told again.
      if (this.cliFor(loaded.cli).needsContext) {
        this.workflowsTold(id).set(undefined);
        if (this.replyFormatTold(id).get()) this.replyFormatTold(id).set("stale");
      }
      const prompt: acp.ContentBlock[] = [
        ...this.contextFor(loaded, id, retry.text),
        ...(this.isCommand(id, retry.text) ? [] : this.holdBlocks(id, true)),
        { type: "text", text: retry.text },
      ];
      const repliesTo = this.lastTurn(id);
      loaded.live.startTurn();
      const { fromUser, update = fromUser } = retry;
      const command = randomUUID();
      this.opts.record(id, { type: "turn_retry", fromUser, update, command });
      this.runTurn(s, loaded, prompt, { fromUser, update, fast: false }, repliesTo, { command });
    } else
      this.opts.record(id, { type: "error", message: "the turn waiting for the login didn't run: the agent was busy" });
  }

  /** Hosts with sessions waiting for a login. */
  hostsWaitingForLogin(): Set<string> {
    return new Set(this.waitingForLogin().flatMap((r) => (this.waitsForLogin(r.id) ? [hostOf(r)] : [])));
  }

  /** The sessions whose turn failed for the login and runs again after it, a restart in between or not. */
  turnsWaitingForLogin(): string[] {
    return this.waitingForLogin().flatMap(({ id, loginWait }) => (loginWait?.retry ? [id] : []));
  }

  private readonly startedAt = new Date().toISOString();
  /** The sessions told that the turn they go on with is from before the hold. */
  private readonly toldOfHold = new Set<string>();
  /** With the server on hold, the sessions whose turn failed for the login before it, and whether the login is back. */
  private readonly heldRetries: Map<string, boolean>;

  private waitsForLogin(id: string) {
    return !!this.opts.registry.get(id)?.loginWait && !this.heldRetries.get(id);
  }

  private waitingForLogin() {
    return this.opts.registry.list().filter((r) => r.loginWait);
  }

  /** Marks the session as waiting for a login, keeping `retry`, the turn that failed, if any. */
  private waitForLogin(id: string, retry?: LoginRetry) {
    // The turn from before the hold stays, if there's no newer one.
    if (!retry && this.heldRetries.has(id)) this.heldRetries.set(id, false);
    else {
      this.heldRetries.delete(id);
      this.opts.registry.update(id, { loginWait: retry ? { retry } : {} });
    }
    this.emit({ type: "login_required", id });
  }

  private refuseWaitingForLogin(id: string) {
    if (this.waitsForLogin(id)) throw new LoginRequiredError("the agent CLI isn't logged in");
  }

  /**
   * The host can't be reached: its client isn't connected, or no agent process is up there and one failed to
   * start the last time it was tried.
   */
  offline(host: string): boolean {
    return this.hosts.get(host)?.error !== undefined;
  }

  /** A host that's still being made, which isn't offline to the user: set by what makes them (see environments/). */
  settingUp: (host: string) => boolean = () => false;

  /** Whether the CLI can be started on the host at all. */
  private runsOn(host: string, cli: AgentCliId): boolean {
    const { command, machine } = this.host(host);
    if (cli === "codex" && !isMeatspaceHost(host)) return !!machine?.codex;
    return !!machine || !!(cli === "claude" ? command : this.opts.codex?.command);
  }

  /** Whether the host's machine was let go so that it can sleep: it isn't offline, and what's done there wakes it. */
  asleep(host: string): boolean {
    return this.hosts.get(host)?.host.machine?.asleep?.() === true;
  }

  /**
   * To be called before doing something on a host: undefined for one that's there to be asked, else (a machine that
   * was let go) resolves once it's up and its agents are caught up with, and fails (HostError) if it doesn't wake.
   */
  wakeHost(host: string): Promise<void> | undefined {
    const agents = this.hosts.get(host);
    return agents?.host.machine?.wake?.()?.then(() => agents.own?.settled?.());
  }

  /** As `wakeHost`, for what waits to hear `host_up` rather than for the wake: whether it has to. */
  startsWaking(host: string): boolean {
    const waking = this.wakeHost(host);
    waking?.catch(() => undefined);
    return !!waking;
  }

  /** Whether something goes on with the agents of a host, which a connection has to stay for. */
  busyOn(host: string): boolean {
    const agents = this.hosts.get(host);
    if (!agents) return false;
    if (agents.isStarting || (agents.holder && !agents.attached) || agents.attached?.isBusy) return true;
    return [...this.sessions.values()].some((s) => {
      if (s.loaded?.host !== host && hostOf(this.opts.registry.get(s.id)) !== host) return false;
      return !!(s.held || s.loading || s.briefing || (s.loaded && !this.isQuiet(s, s.loaded)));
    });
  }

  /** How many of the host's agents are in a turn or have background work. */
  workingOn(host: string): number {
    return this.allLoaded().filter(
      ({ s, loaded: { live, ...on } }) =>
        on.host === host && (live.session.state === "running" || !!live.session.ownTurn || s.work.running.length > 0),
    ).length;
  }

  /** Puts the host's idle agents to sleep, so that none is left loaded on a machine that's let go. */
  async sleepAllOn(host: string): Promise<void> {
    const here = this.allLoaded().filter(({ s, loaded }) => loaded.host === host && this.isQuiet(s, loaded));
    await Promise.all(here.map(({ s }) => this.sleep(s.id)));
  }

  private sleeps(host: string): boolean {
    const there = this.hosts.get(host)?.host;
    return !!there?.maySleep && there.machine?.connected() === false;
  }

  /**
   * Starts the agent process on each offline host, and on each other host in `inUse` that hasn't
   * one, so a host that's down is marked offline, and isn't once it's back. This machine is only
   * tried again once it's offline: its agent process starts when it's first needed.
   */
  async checkHosts(inUse: Iterable<string> = []): Promise<void> {
    const untried = [...inUse].filter((h) => !isMeatspaceHost(h) && !this.hosts.get(h)?.running);
    await Promise.all(
      [...new Set([...this.hostNames().filter((h) => this.offline(h)), ...untried])]
        // A look mustn't wake a machine that sleeps; one that's away is redialed anyway.
        .filter((h) => !this.sleeps(h))
        .map((host) =>
          this.reach(host).catch((e) => {
            if (!(e instanceof HostError)) console.error(`checking host ${host}:`, e);
          }),
        ),
    );
  }

  private stateOf(id: string): AgentSession | undefined {
    const s = this.sessions.get(id);
    const live = s?.loaded?.live ?? s?.asleep?.live;
    if (live) return live.session;
    const record = this.opts.registry.get(id);
    if (!record) return undefined;
    if (s?.dead) return { ...toSession(record, "dead"), ...s.dead };
    if (s?.held) return toSession(record, s.held.running ? "running" : "idle");
    return toSession(record, record.asleep ? "asleep" : "idle");
  }

  /** `path` as a working folder on `host`, if it's allowed there (else FolderError); see ./hosts.ts. */
  resolveFolder(path: string, host = meatspaceHost()): string {
    return this.host(host).resolveFolder(path);
  }

  /** The subfolders of `path` on `host`, or the host's roots without one; see ./folder-list.ts. */
  async listFolders(host: string, path?: string): Promise<FolderListing> {
    await this.wakeHost(host);
    return this.work(host, "its folders can't be listed").listFolders(this.host(host).roots, path);
  }

  /** The subfolders of `path` on this machine, if it's at or under one of `roots` (any, not only the allowed ones); the caller decides who may ask. */
  listLocalFoldersUnder(roots: readonly string[], path?: string): Promise<FolderListing> {
    return this.work(meatspaceHost(), "its folders can't be listed").listFolders(roots, path);
  }

  /** Saves a file attached to a message to the space, in the folder `dir` gives, on `host`, and returns its full path there; see ./attachments.ts. */
  async attach(host: string, spaceId: string, dir: () => Promise<string>, name: string, base64: string) {
    this.refuseMoving(spaceId);
    await this.wakeHost(host);
    const { machine, prefix = [] } = this.host(host);
    if (machine) return machine.attach(spaceId, name, new Uint8Array(Buffer.from(base64, "base64")));
    this.work(host, "files can't be saved there");
    return saveAttachment(prefix, await dir(), name, base64);
  }

  /** The folders a session on `host` may read without asking: the attachments, on this machine. */
  private readableOn(host: string) {
    return isMeatspaceHost(host) ? this.opts.readableDirs : undefined;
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
    const { running } = this.agentsOn(host);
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
    return this.agentsOn(name).host;
  }

  /** Where a new version of what runs the host's agents waits to take over (see `renewHolder`), if it has one apart. */
  updateOf(host: string): Waiting | undefined {
    return this.hosts.get(host)?.own?.update;
  }

  /** What runs the agents on the host called `name`. */
  private agentsOn(name: string): HostAgents {
    const agents = this.hosts.get(name);
    if (!agents) throw new NotFoundError(`no machine ${name}`);
    return agents;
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
      host = meatspaceHost(),
      cli = "claude",
      handover,
      moving = false,
      holdForLogin = false,
      continues,
    }: {
      mode?: string;
      model?: string;
      effort?: string;
      roleId?: string;
      spaceId?: string;
      host?: string;
      cli?: AgentCliId;
      handover?: string;
      /** It's the move itself that starts it (see holdForMove). */
      moving?: boolean;
      /** If the CLI isn't logged in, the session is made anyway, unstarted, to hold what's sent to it. */
      holdForLogin?: boolean;
      /** The session it takes over from as that one can't be loaded: a chat that never came along stays in view. */
      continues?: string;
    } = {},
  ): Promise<AgentSession> {
    if (!moving) this.refuseMoving(spaceId);
    await this.wakeHost(host);
    const folder = this.resolveFolder(cwd, host);
    const role = roleId === undefined ? undefined : this.opts.roles.load(roleId);
    const mode = asked ?? role?.permissionMode ?? DEFAULT_MODE;
    const recordRole = role && roleRecord(role);
    const setup = await this.setupOf({ cwd: folder, cli, role: recordRole, spaceId }, host);
    const guard = this.opts.held?.guard(host, undefined, cli);
    // Nothing is awaited between this and asking it for the session: until then it doesn't show that it's needed.
    const runtime = await this.ensureRuntime(host, cli);
    // The tools are served before the session exists, so they learn its id once it does.
    let started: string | undefined;
    const made = await runtime
      .newSession({
        cwd: folder,
        role: recordRole && sessionRole(recordRole),
        tools: this.toolsFor(host, () => started, spaceId),
        skillOverrides: this.opts.skillOverrides?.(),
        readable: this.readableOn(host),
        guard: guard?.hook,
      })
      .catch((e) => {
        if (!isAuthRequired(e)) throw e;
        if (!holdForLogin) throw new LoginRequiredError("the agent CLI isn't logged in");
        return undefined;
      });
    const earlier = this.earlierThan(continues);
    const fields = {
      cwd: folder,
      title: titleOf(role, folder),
      role: recordRole,
      spaceId,
      host,
      cli,
      handover,
      earlier,
    };
    if (!made) return this.addUnstarted(fields);
    const { sessionId: id, modes, model, effort } = made;
    // A session id is ours to identify it by only if it's new (another host's agent could reuse one). Another
    // host's must also look like one, as it names logs and files here, and not be an ended session's or a task's.
    const unfit = isRemote({ host }) && (!SESSION_ID.test(id) || !!this.opts.history?.(id).length);
    if (unfit || this.opts.registry.get(id) || this.sessions.get(id)?.loaded) {
      void runtime.closeSession(id).catch(() => undefined);
      throw new HostError(`machine ${host} returned a session id that is taken or malformed`);
    }
    started = id;
    const record = this.addRecord(id, fields);
    if (guard) this.opts.registry.update(id, { guard: guard.key });
    const live = this.liveSession({
      ...toSession(record, "idle"),
      modes,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    });
    live.showHistory(this.earlierChat(record));
    this.managed(id).loaded = { live, runtime, host, cli };
    this.touch(id);
    await this.startIn(live, runtime, mode);
    if (modelAsked) await this.startOn(live, runtime, modelAsked);
    if (effortAsked) await this.startEffort(live, runtime, effortAsked);
    this.recordOffered(live);
    this.recordReady(id, host, setup);
    this.shareModels(id, host);
    this.emit({ type: "ready", id });
    return live.session;
  }

  private addRecord(
    id: string,
    { cwd, title, role, spaceId, host, cli, handover, earlier }: NewRecord,
    loginWait?: SessionRecord["loginWait"],
  ): SessionRecord {
    const record: SessionRecord = {
      id,
      cwd,
      title,
      createdAt: new Date().toISOString(),
      ...(role ? { role } : {}),
      ...(spaceId ? { spaceId } : {}),
      ...storedHost(host),
      ...(cli !== "claude" ? { cli } : {}),
      ...(handover ? { handover } : {}),
      ...(earlier ? { earlier } : {}),
      ...(loginWait ? { loginWait } : {}),
      ...this.formatAtStart(),
    };
    this.opts.registry.add(record);
    this.opts.record(id, {
      type: "session_created",
      cwd,
      ...(role ? { role: { id: role.id, version: role.version } } : {}),
      ...storedHost(host),
      ...(spaceId ? { spaceId } : {}),
    });
    return record;
  }

  /** The chats a session that takes over from `id` shows above its own: none unless `id` was handed over without one. */
  private earlierThan(id: string | undefined): string[] | undefined {
    const record = id === undefined ? undefined : this.opts.registry.get(id);
    return record && (record.lost || record.earlier) ? [...(record.earlier ?? []), record.id] : undefined;
  }

  private earlierChat({ earlier = [] }: SessionRecord) {
    return earlier.flatMap((id) => timedChatFromLog(this.opts.history?.(id) ?? []));
  }

  /** The session's chat as the log has it, after those it goes on from. */
  private loggedChat(record: SessionRecord) {
    return [...this.earlierChat(record), ...timedChatFromLog(this.opts.history?.(record.id) ?? [])];
  }

  /** A session the CLI refused to start for want of a login: see `loginWait.unstarted`. */
  private addUnstarted(fields: NewRecord): AgentSession {
    const { id } = this.addRecord(randomUUID(), fields, { unstarted: true });
    this.emit({ type: "login_required", id });
    return this.get(id) as AgentSession;
  }

  /** Whether the session never started, for want of a login. */
  unstarted(id: string): boolean {
    return !!this.opts.registry.get(id)?.loginWait?.unstarted;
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
    this.opts.held?.modeSet(id);
  }

  /**
   * Picks a mode or model for a session that isn't loaded (asleep, or not opened since a restart):
   * it's recorded, shown, and applied when the session next loads. False if it's loaded or loading.
   */
  private setUnloaded(id: string, what: "mode" | "model" | "effort", value: string): boolean {
    if (this.isLoaded(id)) return false;
    const session = this.get(id);
    if (!session) throw new NotFoundError(`no session ${id}`);
    const offered =
      what === "mode" ? session.modes?.availableModes.map((m) => m.id) : session[what]?.options.map((o) => o.value);
    if (!offered) throw new ConflictError(`session is not loaded and its ${what}s aren't known yet`);
    if (!offered.includes(value)) throw new SessionOptionError(`no ${what} ${value}`);
    this.opts.registry.update(id, { [what]: value });
    if (what === "mode") this.opts.held?.modeSet(id);
    this.refreshShown(id);
    return true;
  }

  /** Fails while nobody knows whether the session still runs: if it does, it wouldn't get what's picked now. */
  private refuseHeld(id: string) {
    if (!this.sessions.get(id)?.held) return;
    this.refuseDisconnected(hostOf(this.opts.registry.get(id)));
    throw new ConflictError("Meatspace is only just reaching this agent: try again in a moment");
  }

  /** Whether it's loaded, or loading. */
  private isLoaded(id: string): boolean {
    const s = this.sessions.get(id);
    return !!s?.loaded || !!s?.loading;
  }

  /** Updates the view of an unloaded session, if it's being shown, from its record. */
  private refreshShown(id: string) {
    const s = this.sessions.get(id);
    const shown = s?.asleep?.live ?? s?.preview;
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
      if (hostOf(record) !== host || cliOf(record) !== cliOf(source)) continue;
      if (this.isLoaded(id)) continue;
      const offered = withFreshModels(record, fresh);
      if (!offered || isDeepStrictEqual(offered, record.offered)) continue;
      this.opts.registry.update(id, { offered });
      this.refreshShown(id);
    }
  }

  /** Switches the loaded session's model to one the agent offers, and records it so a reload keeps it. */
  async setModel(id: string, value: string) {
    this.refuseHeld(id);
    if (this.setUnloaded(id, "model", value)) return;
    const { live, runtime, host } = this.loaded(id);
    this.refuseDisconnected(host);
    this.touch(id);
    await this.applyModel(live, runtime, value);
    this.opts.registry.update(id, { model: value });
  }

  /** Switches the loaded session's thinking level to one its model offers, and records it so a reload keeps it. */
  async setEffort(id: string, value: string) {
    this.refuseHeld(id);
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
      const own = this.sessions.get(id)?.loaded?.lowered ? live.session.effort?.current : undefined;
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
    const mode = this.cliOn(hostOf(live.session), live.session.cli ?? "claude").startMode(asked);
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
    const known = this.sessions.get(id);
    const shown = known?.asleep?.live ?? known?.preview ?? known?.loaded?.live;
    if (shown) return Promise.resolve(shown);
    const record = this.opts.registry.get(id);
    if (!record) return Promise.reject(new NotFoundError(`no session ${id}`));
    const s = this.managed(id);
    if (s.dead) {
      // A crashed one is shown as it is, from its log, until it's restarted: the restart takes this view over.
      const live = this.shownFromLog(record, "dead");
      live.setSession({ ...live.session, ...s.dead });
      s.preview = live;
      return Promise.resolve(live);
    }
    const live = this.shownFromLog(record, record.asleep ? "asleep" : "idle");
    if (record.asleep && !s.loading) s.asleep = { live, closed: Promise.resolve() };
    else s.preview = live;
    return Promise.resolve(live);
  }

  /**
   * A space's crashed agent takes nothing until it's restarted (woken), so it stays crashed until
   * then. Other sessions are loaded again by a prompt, which is how a remote host's sessions come
   * back once it's reachable.
   */
  private refuseCrashedSpaceAgent(id: string) {
    if (this.sessions.get(id)?.dead && this.opts.registry.get(id)?.spaceId)
      throw new ConflictError("the agent crashed: restart it first");
  }

  /** Whether a crashed session is being restarted: loaded again after its agent process died. */
  restarting(id: string): boolean {
    const s = this.sessions.get(id);
    return !!s?.loading && !!s.dead;
  }

  /** Wakes a sleeping session, or restarts a crashed one (any other is just loaded if it isn't). */
  async wake(id: string): Promise<AgentSession> {
    return (await this.open(id)).session;
  }

  /**
   * The loaded session, loading it from its transcript first if needed (which wakes a sleeping
   * one). Concurrent opens share one load. `moving`: it's the move itself that loads it (see holdForMove).
   */
  async open(id: string, { moving = false } = {}): Promise<LiveSession> {
    const record = this.opts.registry.get(id);
    if (!record) throw new NotFoundError(`no session ${id}`);
    if (!moving) this.refuseMoving(record.spaceId);
    const s = this.managed(id);
    if (s.loading) return s.loading;
    if (s.loaded) return s.loaded.live;
    // There's nothing to load.
    if (this.unstarted(id)) throw new LoginRequiredError("the agent CLI isn't logged in");
    if (s.held) {
      const host = hostOf(record);
      this.refuseDisconnected(host);
      const agents = this.agentsOn(host);
      await (agents.own ? this.holderOf(agents) : this.cutOffHeld(agents));
      // It's loaded by now, or it was cut off.
      return this.open(id, { moving });
    }
    s.loading = this.load(s).finally(() => {
      s.loading = undefined;
    });
    return s.loading;
  }

  /**
   * Starts a turn with `text`, with the session's briefing on top unless `text` is one of the
   * session's slash commands (which must start its prompt; the briefing waits for the
   * next prompt). A briefing that fails is left out. `fromUser`: the prompt came
   * from the user (their message, or a task of theirs that shows in What's new), not another agent.
   * `update`: the turn gives the space new updates (default: when `fromUser`); other agents' turns set it, bar briefings.
   * `sentByUser`: the user sent it just now, so its reply always shows (default: `fromUser`; a schedule of theirs isn't).
   * `continues`: Meatspace carrying on the last turn, so its reply is owed to whoever that one's was. `fromLastRun`:
   * the turn it carries on is from before this start, though what waited in the inbox may have gone since.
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
      fromLastRun = false,
      sentByUser,
      byAgent: fromAgent = false,
      wrote = text,
      fast = false,
      conversation = false,
      about,
      entry,
      hold,
      unheld,
      writtenAt,
    }: {
      fromUser?: boolean;
      update?: boolean;
      skipBriefing?: boolean;
      continues?: boolean;
      fromLastRun?: boolean;
      sentByUser?: boolean;
      /** Another agent sent it. */
      byAgent?: boolean;
      /** What the user wrote or did, if `text` isn't just that (they ran a workflow, say). */
      wrote?: string;
      /** Runs this turn at low effort; see `atLowEffort`. */
      fast?: boolean;
      /** The user said it in conversation mode, which the agent is told. */
      conversation?: boolean | undefined;
      /** What its turn is about, if the user didn't write it (see AgentEvent). */
      about?: TurnAbout | undefined;
      /** The inbox entry it delivers. */
      entry?: string;
      /**
       * This turn, and those after it until the user writes, can run nothing (see ./held.ts); CannotHoldError for an
       * agent that can't be held so, unless the user sent the message on to it: then it gets `unheld` instead.
       */
      hold?: Held | undefined;
      unheld?: string | undefined;
      /** When the user wrote it, if not just now. */
      writtenAt?: string | undefined;
    } = {},
  ) {
    const update = news ?? fromUser;
    this.refuseStopping();
    this.refuseCrashedSpaceAgent(id);
    this.refuseWaitingForLogin(id);
    this.refuseDisconnected(hostOf(this.opts.registry.get(id)));
    // A try rather than .catch(), which would add a tick after the load for an end() to get in before the prompt.
    try {
      await this.open(id);
    } catch (e) {
      if (!isAuthRequired(e)) throw e;
      this.waitForLogin(id);
      throw new LoginRequiredError("the agent CLI isn't logged in");
    }
    const holding = hold && (await this.holdable(id)) ? hold : undefined;
    if (hold && !holding) {
      if (unheld === undefined) throw new CannotHoldError(CANT_HOLD);
      text = unheld;
    }
    const s = this.managed(id);
    // A held session's turns that aren't the user's get no news of other spaces, which it could pass on.
    const quiet = !!holding || (!!this.opts.held?.of(id) && !(sentByUser ?? fromUser));
    const brief = !skipBriefing && !quiet && !this.isCommand(id, text);
    const idle = () => {
      this.refuseStopping();
      const loaded = this.loaded(id);
      if (loaded.live.session.state !== "idle") throw new ConflictError(`session is ${loaded.live.session.state}`);
      if (s.briefing) throw new ConflictError("session is taking another prompt");
      // Claude Code is in a turn of its own that we haven't seen start: a prompt now would be folded into it
      // without a turn of its own. The user's message goes anyway; anything else waits for that turn's end.
      if (s.turn.current && (!fromUser || hold)) throw new ConflictError("session is in a turn Claude Code started");
      return loaded;
    };
    let briefing: Briefing | undefined;
    if (brief && this.opts.brief) {
      if (fromUser) {
        // The user's message never waits for a briefing: it goes with the one that's ready; with none (a quick send,
        // a slow summarizer, a restart) it goes at once with the plain facts from the log, so the chip still clears.
        briefing = this.takeReady(s);
        if (!briefing) {
          s.prepared = undefined;
          briefing = await this.plainBriefing(id);
        }
      } else {
        // Refused before the briefing is written, if it would be after; and kept awake meanwhile.
        idle();
        this.touch(id);
        s.briefing = true;
        try {
          // What's written ahead may predate what this prompt's turn is about (an inbox briefing, say): a fresh one is written.
          if (s.prepared?.done) s.prepared = undefined;
          briefing = await this.prepareBriefing(id);
          s.prepared = undefined;
        } finally {
          s.briefing = false;
        }
      }
    }
    // No await between the state check and `running`, so a second prompt is refused.
    const loaded = idle();
    // Nothing is awaited between holding or letting go and the prompt being on its way.
    let wasInAsk = false;
    if (holding) this.opts.held?.hold(id, holding, new Date(this.now()).toISOString());
    else if ((sentByUser ?? fromUser) && !continues)
      wasInAsk = !!this.opts.held?.release(id, writtenAt ?? new Date(this.now()).toISOString());
    const context = [
      ...(quiet ? [] : this.contextFor(loaded, id, text)),
      ...conversationBlocks(conversation),
      ...(this.isCommand(id, text) ? [] : this.holdBlocks(id, continues, fromLastRun)),
    ];
    // It goes in place of the turn that waited for the login.
    if (this.heldRetries.delete(id)) this.opts.registry.update(id, { loginWait: undefined });
    // Kept for the user's own turn: a held one could pass it on.
    const handover = text.startsWith("/") || quiet ? undefined : loaded.live.session.handover;
    if (handover) text = `${handover}\n\n${text}`;
    if (briefing?.text) text = `${briefing.text}\n\n${text}`;
    const prompt: acp.ContentBlock[] = [{ type: "text", text }];
    const cutOff = continues ? this.lastTurn(id) : undefined;
    const answersUser = (sentByUser ?? fromUser) || !!cutOff?.answersUser;
    const byAgent = fromAgent || !!cutOff?.byAgent;
    loaded.live.addUserMessage(prompt);
    const command = randomUUID();
    this.opts.record(id, {
      type: "prompt",
      text,
      ...(answersUser && { answersUser }),
      ...(byAgent && { byAgent }),
      ...((sentByUser ?? fromUser) && { wrote }),
      ...(fromUser && { fromUser }),
      ...(update && { update }),
      ...(fast && { fast }),
      command,
      ...(entry && { entry }),
      ...(conversation && { conversation }),
    });
    const sent = () => {
      briefing?.accept();
      if (!handover) return;
      this.opts.registry.update(id, { handover: undefined });
      loaded.live.setSession({ ...loaded.live.session, handover: undefined });
    };
    const goesOn = continues || (sentByUser ?? fromUser);
    if (sentByUser ?? fromUser) this.userWrote(id, wrote);
    this.runTurn(
      s,
      loaded,
      [...context, ...prompt],
      { fromUser, update, fast },
      { answersUser, byAgent },
      // One that goes on with the last turn stays in the mode that had.
      {
        command,
        sent,
        about: about ?? (goesOn ? undefined : {}),
        backFromAsk: wasInAsk,
      },
    );
  }

  /** The agent said its context was compacted. */
  compacted(id: string) {
    this.opts.record(id, { type: "compacted" });
  }

  /** The user's message is with the agent, or waits for it. */
  userWrote(id: string, text: string, { waiting }: { waiting?: true } = {}) {
    this.emit({ type: "user_message", id, text, ...(waiting && { waiting }) });
  }

  /**
   * What the agent is told of a hold: that there is one, or that the turn it goes on with (`continues`) is from before
   * one. That's its last, or with `fromLastRun` the last but for what its inbox has delivered since this start.
   */
  private holdBlocks(id: string, continues: boolean, fromLastRun = false): acp.ContentBlock[] {
    const { onHold, heldSince } = this.opts;
    if (onHold) return [contextBlock(ON_HOLD_NOTE)];
    if (!heldSince || !continues || this.toldOfHold.has(id)) return [];
    const last = this.opts
      .history?.(id)
      .findLast((e) => e.type === "prompt" && !(fromLastRun && e.entry && e.ts >= this.startedAt));
    if (!last || last.ts >= heldSince) return [];
    this.toldOfHold.add(id);
    return [contextBlock(heldSinceNote(heldSince))];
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
    const loaded = this.sessions.get(id)?.loaded;
    if (!loaded) return;
    const end = await new Promise<SteerEnd>((done) => loaded.runtime.steer(id, [contextBlock(text)], done));
    if ("error" in end || !end.taken) loaded.context = [loaded.context, text].filter(Boolean).join("\n\n");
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
   * Puts the session at low effort for `turn` if it's `fast`, else back at its own if the last one left it low. Only
   * the running session is told: nothing records or shows the low level, so a restart or a reload comes back on the
   * session's own. If putting it back failed after the last turn, this tries again.
   */
  private async setTurnEffort(id: string, loaded: Loaded, turn: PromptedTurn) {
    const { live, runtime } = loaded;
    await loaded.restoring;
    const { effort } = live.session;
    if (!turn.fast || effort?.current === "low" || !effort?.options.some((o) => o.value === "low"))
      return this.restoreEffort(id, loaded);
    loaded.lowered = true;
    await runtime.setEffort(id, "low").catch((e: Error) => live.addError(`fast mode didn't take: ${e.message}`));
  }

  private restoreEffort(id: string, loaded: Loaded): Promise<void> | undefined {
    if (!loaded.lowered) return;
    const { live, runtime } = loaded;
    const own = live.session.effort?.current;
    const restore = async () => {
      try {
        if (own) await runtime.setEffort(id, own);
        loaded.lowered = false;
      } catch (e) {
        // A dead process, or one put to sleep, takes the low level with it.
        if (this.sessions.get(id)?.loaded === loaded)
          live.addError(`setting the thinking level back failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    loaded.restoring ??= restore().finally(() => {
      loaded.restoring = undefined;
    });
    return loaded.restoring;
  }

  /**
   * Sends `text` into the turn that's running (steering), shown in the chat as a steering message. Resolves
   * whether it went in: false when no turn of ours is running, in which case it's a prompt's to send.
   * Claude Code can take it mid-turn, but a prompt sent then is folded into the turn without a turn of
   * its own; this is the adapter's steering request, which is how it's meant to be sent.
   * `wrote`, `about`: as for `prompt`.
   */
  async steer(
    id: string,
    text: string,
    {
      fromUser = false,
      wrote = text,
      conversation = false,
      about,
      entry,
    }: {
      fromUser?: boolean;
      wrote?: string;
      conversation?: boolean | undefined;
      about?: TurnAbout | undefined;
      /** The inbox entry it delivers. */
      entry?: string;
    } = {},
  ): Promise<boolean> {
    this.refuseStopping();
    const loaded = this.loaded(id);
    this.refuseDisconnected(loaded.host);
    if (loaded.live.session.state !== "running") return false;
    const prompt: acp.ContentBlock[] = [{ type: "text", text }];
    const command = randomUUID();
    const what = {
      text,
      command,
      ...(entry && { entry }),
      ...(fromUser && { answersUser: true, wrote }),
      ...(conversation && { conversation }),
      ...(about && { about }),
    };
    this.opts.record(id, { type: "steer_sent", ...what });
    return new Promise((resolve, reject) => {
      const done = (end: SteerEnd) => {
        // One that fails may have been taken, so it isn't logged as refused.
        if ("error" in end) return reject(end.error);
        if (end.taken) this.steered(id, loaded, what);
        else this.opts.record(id, { type: "steer_refused", command });
        resolve(end.taken);
      };
      loaded.runtime.steer(id, [...conversationBlocks(conversation), ...prompt], done, command);
    });
  }

  /** The agent took `what` into its turn. */
  private steered(id: string, { live }: Loaded, { about, ...what }: SteerSent) {
    this.touch(id);
    this.managed(id).turn.steered(!!what.answersUser);
    live.addUserMessage([{ type: "text", text: what.text }], true);
    this.opts.record(id, { type: "prompt", steering: true, ...what });
    if (what.answersUser) this.userWrote(id, what.wrote ?? what.text);
    this.emit({ type: "steered", id, about: about ?? (what.answersUser ? undefined : {}) });
  }

  /** What became of a steer that a server before this one sent. */
  private steerKnown(id: string, loaded: Loaded, command: string, end: SteerEnd) {
    const what = loaded.steers?.get(command);
    if (!what) return;
    loaded.steers?.delete(command);
    const { entry, text, wrote, conversation } = what;
    // It may have been taken, so it isn't sent again by itself; an entry of the inbox still is, as ever.
    if ("error" in end) return loaded.live.addError(`a message sent into the turn may not have arrived: ${text}`);
    const { taken } = end;
    if (taken) this.steered(id, loaded, what);
    else this.opts.record(id, { type: "steer_refused", command });
    this.emit({ type: "steer_known", id, taken, entry, text, wrote, conversation });
  }

  /**
   * Asks for what became of the steers that nothing has said of yet: under the ids they had, so the holder sends only
   * those it never got. One whose turn is over is as good as refused.
   */
  private steerAgain(id: string, loaded: Loaded, inTurn: boolean) {
    for (const { command, text, conversation } of loaded.steers?.values() ?? []) {
      if (!inTurn) {
        this.steerKnown(id, loaded, command, { taken: false });
        continue;
      }
      const prompt: acp.ContentBlock[] = [...conversationBlocks(!!conversation), { type: "text", text }];
      const done = (end: SteerEnd) =>
        this.sessions.get(id)?.loaded === loaded && this.steerKnown(id, loaded, command, end);
      loaded.runtime.steer(id, prompt, done, command);
    }
  }

  /**
   * Runs a turn with `prompt`, already shown and recorded as the user's message with `command` as its id. `sent` runs
   * once it's with the agent: not if it's stopped before.
   */
  private runTurn(
    s: ManagedSession,
    loaded: Loaded,
    prompt: acp.ContentBlock[],
    what: PromptedFor,
    repliesTo: RepliesTo,
    {
      command,
      sent,
      about,
      backFromAsk,
    }: { command: string; sent?: () => void; about?: TurnAbout | undefined; backFromAsk?: boolean },
  ) {
    const { id } = s;
    const { live, runtime } = loaded;
    this.touch(id);
    const lastPromptAt = new Date(this.now()).toISOString();
    this.opts.registry.update(id, { lastPromptAt, limit: undefined });
    const turn = s.turn.startPrompted({ ...what, text: textOf(prompt), command }, repliesTo);
    live.setSession({ ...live.session, lastPromptAt, state: "running", error: undefined });
    this.emit({ type: "turn_start", id, about });
    const done = (end: PromptEnd) => this.promptEnded(s, loaded, turn, end);
    const send = () => {
      runtime.prompt(id, prompt, done, command);
      sent?.();
    };
    if (!turn.fast && !loaded.lowered && !backFromAsk) return send();
    void (backFromAsk ? this.backFromAsk(id, loaded) : Promise.resolve())
      .then(() => this.setTurnEffort(id, loaded, turn))
      .then(
        () => {
          // Stopped before the prompt went, when the agent had no turn yet to stop.
          if (turn.stopped) done({ stopReason: "cancelled" });
          else send();
        },
        (error: Error) => done({ error }),
      );
  }

  /** Puts a session an older version left in Ask mode back in its own. */
  private async backFromAsk(id: string, { live, runtime }: Loaded) {
    const mode = this.opts.registry.get(id)?.mode;
    if (mode && live.session.modes?.currentModeId === SAFE_MODE)
      await this.applyMode(live, runtime, mode).catch((e: Error) => live.addError(e.message));
  }

  /** Whether the loaded session can be held; one loaded without the hook is loaded again, if nothing goes on in it. */
  private async holdable(id: string): Promise<boolean> {
    const held = this.opts.held;
    if (!held || !this.opts.tools) return false;
    const s = this.managed(id);
    const { host } = this.loaded(id);
    const record = this.opts.registry.get(id);
    if (record && held.guard(host, undefined, cliOf(record)) && !record.guard && this.isQuiet(s, this.loaded(id))) {
      await this.sleep(id);
      await this.wake(id);
    }
    const { live } = this.loaded(id);
    const background = s.work.running.length > 0;
    return held.canHold(id, { host, cwd: live.session.cwd, background });
  }

  /** Set while the session may only ask (see ./held.ts). */
  heldOf(id: string): Held | undefined {
    return this.opts.held?.of(id);
  }

  /** What answers a held session's request at once, as the user isn't to be asked in that turn. */
  private refusal(id: string, request: AgentRequest): RequestAnswer | undefined {
    if (!this.opts.held?.of(id)) return undefined;
    if (request.kind === "question") return { action: "decline" };
    const no = request.params.options.find((o) => o.kind === "reject_once");
    return { outcome: no ? { outcome: "selected", optionId: no.optionId } : { outcome: "cancelled" } };
  }

  /** Within the event of the turn's end, so the log has all that comes of it with that event. */
  private promptEnded(s: ManagedSession, loaded: Loaded, turn: PromptedTurn, end: PromptEnd) {
    void this.restoreEffort(s.id, loaded);
    this.opts.held?.turnEnded(s.id, new Date(this.now()).toISOString());
    if ("error" in end) this.turnFailed(s, loaded, turn, end.error);
    else {
      try {
        this.turnEnded(s, loaded, turn, end.stopReason);
      } catch (e) {
        // It's over whatever went wrong here: left running, it could be neither stopped nor followed by another.
        this.turnFailed(s, loaded, turn, e as Error);
        throw e;
      }
    }
  }

  private turnEnded(s: ManagedSession, { live }: Loaded, turn: PromptedTurn, stopReason: acp.StopReason) {
    const { id } = s;
    const { fromUser, update } = turn;
    // An agent that was ended mid-turn is gone: nothing more to record.
    if (!this.opts.registry.get(id)) return;
    this.opts.record(id, { type: "turn_end", stopReason });
    // The next prompt's briefing is written while the session is idle, so it's ready by then.
    if (this.opts.brief && this.opts.briefAhead !== false) void this.prepareBriefing(id);
    // Idle time counts from the end of a turn, so a long one isn't slept as soon as it ends.
    this.touch(id);
    this.reapEnded(s, live);
    if (stopReason !== "end_turn" && stopReason !== "cancelled") live.addError(`turn stopped: ${stopReason}`);
    if (s.turn.current !== turn) return;
    const whole = !compactedInTurn(this.opts.history?.(id) ?? []);
    const ended = live.endTurn(stopReason, s.turn.end(), whole && stopReason === "end_turn");
    this.setState(live, "idle");
    this.emit({ type: "turn_end", id, stopReason, fromUser, update, ...ended });
  }

  private turnFailed(s: ManagedSession, loaded: Loaded, turn: PromptedTurn, e: Error) {
    const { id } = s;
    const { fromUser, update, text } = turn;
    const { live } = loaded;
    // A dead process has already marked the session dead.
    if (s.turn.current !== turn) return;
    // This turn is over; its prompt runs again, as a new one, once the CLI is logged in.
    if (isAuthRequired(e)) {
      this.opts.record(id, { type: "turn_over" });
      s.turn.end();
      this.setState(live, "idle");
      return this.waitForLogin(id, { text, fromUser, update });
    }
    if (isCliGone(e)) return void this.crash(s, loaded, "the session's agent process died");
    live.addError(e.message);
    const limit = limitError(e);
    this.opts.record(id, { type: "turn_over" });
    live.endTurn("error", s.turn.end());
    this.setState(live, "idle");
    if (limit) this.noteLimit(id, () => this.markCutOff(id, live, limit.resetsAt));
    this.emit({ type: "turn_end", id, stopReason: `error: ${e.message}`, fromUser, update });
  }

  /**
   * Something changed that the session's next briefing should cover: the one written ahead is written again
   * (after the one being written, which may have missed it), so it's ready by the next prompt. Resolves when it is. `force`: even with `briefAhead` off.
   */
  async refreshBriefing(id: string, { force = false } = {}): Promise<void> {
    if (!this.opts.brief || !this.opts.registry.get(id) || (!force && this.opts.briefAhead === false)) return;
    const s = this.managed(id);
    const current = s.prepared;
    if (current && !current.done) await current.written;
    // Another refresh got there first while this one waited: its briefing is as fresh.
    const now = s.prepared;
    if (now !== current) return void (await now?.written);
    // The one that's ready stays, for a message that comes while the new one is written.
    s.prepared = undefined;
    await this.prepareBriefing(id, current?.done ? current.briefing : current?.previous);
  }

  /** Starts writing the session's next briefing, unless it already is; resolves with it. */
  prepareBriefing(id: string, previous?: Briefing): Promise<Briefing | undefined> {
    const s = this.managed(id);
    if (s.prepared) return s.prepared.written;
    const entry: PreparedBriefing = { done: false, written: Promise.resolve(undefined), previous };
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
    s.prepared = entry;
    return entry.written;
  }

  /**
   * The briefing the session's next message would carry, to look at: the one written ahead, else one is written now.
   * It's kept for that message, and nothing is accepted. None if it couldn't be written.
   */
  nextBriefing(id: string): Promise<Briefing | undefined> {
    const s = this.managed(id);
    // One with no text was written before there was anything to show, or threw: it's written again.
    const { done, briefing } = s.prepared ?? {};
    if (done && (!briefing?.text || briefing.withdrawn?.())) s.prepared = undefined;
    return this.prepareBriefing(id);
  }

  /** A briefing from the log alone, with no summary (nothing to wait for), for a user's message with none ready. */
  private plainBriefing(id: string): Promise<Briefing | undefined> {
    return this.opts.brief!(id, { plain: true }).catch((e: Error) => {
      this.opts.record(id, { type: "error", message: `briefing failed: ${e.message}` });
      return undefined;
    });
  }

  /** The session's briefing, without its summary if that takes too long: the turn waits for it. */
  private async briefingInTime(id: string): Promise<Briefing | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(resolve, this.opts.summaryWaitMs ?? SUMMARY_WAIT_MS, "late");
    });
    const written = this.opts.brief!(id).catch((e: Error) => {
      this.opts.record(id, { type: "error", message: `briefing failed: ${e.message}` });
      return undefined;
    });
    const briefing = await Promise.race([written, late]).finally(() => clearTimeout(timer));
    return briefing === "late" ? this.plainBriefing(id) : briefing;
  }

  /** The briefing written ahead for the session, if it's ready (even one with nothing to say: accepting it moves the cursor); taking it clears it. */
  private takeReady(s: ManagedSession): Briefing | undefined {
    const have = s.prepared;
    if (!have) return undefined;
    // A newer one still being written: the user's message doesn't wait for it, and goes with the one before.
    const ready = have.done ? have.briefing : have.previous;
    if (!have.done && !ready) return undefined;
    s.prepared = undefined;
    return ready?.withdrawn?.() ? undefined : ready;
  }

  /**
   * The pending briefing for a turn Claude Code starts by itself (finished background work, a Monitor event, a
   * wakeup), where we send no prompt to carry it: the hook on every turn's start asks for it (see sessionMeta).
   * Nothing if the turn is one of our prompts', which carried or skipped it, or another prompt is taking it. `once` marks it as taken when the agent has it.
   */
  async autonomousBriefing(id: string, once: Once = (told) => told()): Promise<string | undefined> {
    const s = this.sessions.get(id);
    if (s?.turn.current?.kind === "prompted" || s?.briefing) return undefined;
    if (s?.loaded && !s.turn.hooked) {
      this.opts.record(id, { type: "own_turn" });
      s.turn.hookRan();
      this.touch(id);
    }
    // The news of other spaces isn't for a turn that may only answer another Meatspace.
    if (!this.opts.brief || this.opts.held?.of(id)) return undefined;
    if (s) s.briefing = true;
    try {
      const briefing = await this.briefingInTime(id);
      if (!briefing?.text) return undefined;
      once(() => {
        briefing.accept();
        if (s) s.prepared = undefined;
      });
      return briefing.text;
    } finally {
      if (s) s.briefing = false;
    }
  }

  /**
   * The turn Claude Code started by itself stopped (its Stop hook). If we never saw it end, as with a
   * wakeup or a Monitor event that sends no task update, this is its end: what waited for it is delivered.
   * `error`: it died instead, on an API error such as the usage limit (its StopFailure hook).
   */
  autonomousTurnStopped(id: string, error?: string) {
    const s = this.sessions.get(id);
    const live = s?.loaded?.live;
    const turn = s?.turn.current;
    if (!s || !live || turn?.kind === "prompted") return;
    this.noteLimit(id, () => {
      if (error) this.noteSelfTurnFailed(id, live);
      else if (s.turn.hooked) this.clearLimitCutOff(id);
    });
    if (!turn) return;
    const stopReason = error ? `error: ${error}` : "end_turn";
    if (error) live.addError(`turn stopped: ${error}`);
    // A turn seen starting (a "stopped" notice on load, say) has no start hook to have marked it, yet this is its end too.
    if (turn.kind === "own") {
      return this.endOwnTurn(s, live, turn, stopReason);
    }
    const reply = this.endHookTurn(s);
    if (live.session.state === "idle" && this.mayTakeTurn(live)) {
      this.reapEnded(s, live);
      const ended = live.endTurn(stopReason, reply);
      this.emit({ type: "turn_end", id, stopReason, fromUser: false, update: true, ...ended });
    }
  }

  /** Ends a turn that only its hook told of, in the log too: nothing else there says it's over. */
  private endHookTurn(s: ManagedSession) {
    this.opts.record(s.id, { type: "turn_over" });
    this.touch(s.id);
    return s.turn.end();
  }

  /** At a turn's end, which mustn't be lost if what the usage limit did to it can't be written. */
  private noteLimit(id: string, note: () => void) {
    try {
      note();
    } catch (e) {
      console.error(`agents: noting the usage limit of ${id} failed:`, e);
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
    if (isRemote(session) && !this.hosts.get(hostOf(session))?.host.machine) return;
    const notBefore = notBeforeFor(resetsAt ?? record.limit?.notBefore, record.limitResumedAt, this.now());
    this.opts.registry.update(id, { limit: { ...(notBefore && { notBefore }) } });
  }

  /**
   * The host's Claude account is another: what the one before had used up says nothing now, so the turns its limit
   * cut off are due, and the ones waiting for a login have one.
   */
  accountChanged(host: string) {
    for (const r of this.opts.registry.list())
      if (r.limit && cliOf(r) === "claude" && hostOf(r) === host)
        this.opts.registry.update(r.id, { limit: {}, limitResumedAt: undefined });
    this.loginRestored(host, "claude");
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
    return !isRemote(session) || this.ownTurns.allow(hostOf(session));
  }

  private loadedLive(id: string): LiveSession | undefined {
    return this.sessions.get(id)?.loaded?.live;
  }

  /** Cancels the running turn; its waiting requests (permissions, questions) resolve as cancelled. */
  async cancel(id: string) {
    // Stopped by the user: not to be resumed, even if the limit cut it off.
    this.clearLimitCutOff(id);
    const loaded = this.loaded(id);
    this.refuseDisconnected(loaded.host);
    const { live, runtime } = loaded;
    this.touch(id);
    const s = this.managed(id);
    const turn = s.turn.current;
    if (!turn) {
      // Stop is also how the user clears a wait on background work that will never report back.
      this.clearBackground(s, live);
      this.emit({ type: "stopped", id });
      return;
    }
    live.cancelPending();
    if (turn.kind === "prompted") turn.stopped = true;
    await runtime.cancel(id);
    // A turn Claude Code started by itself may never end (the adapter reports no end for a cancel of it, or
    // lost it in a restart), and nothing else would end it: a stop is its end.
    const { current } = s.turn;
    if (current?.kind === "own") {
      this.endOwnTurn(s, live, current, "cancelled");
    } else if (current?.kind === "hook") this.endHookTurn(s);
    this.clearBackground(s, live);
    this.emit({ type: "stopped", id });
  }

  /** Ends the tracked background work of a session: the user stopped it, or it can no longer report. */
  private clearBackground(s: ManagedSession, live: LiveSession) {
    for (const taskId of s.work.running) {
      const change: BackgroundTask = { type: "background_task", taskId, state: "stopped", byUser: true };
      this.opts.record(s.id, change);
      s.work.apply(change);
    }
    if (live.session.background) live.setSession({ ...live.session, background: undefined, backgroundWork: undefined });
  }

  /**
   * Asks the user on session `id`'s permission card whether it may do what `toolCall` describes, as for one of its
   * agent's own tool calls, and waits for the answer: true for Allow. Cancelled (the turn cancelled) is a no, and so is
   * `signal`, which takes the card back.
   */
  async askUser(id: string, toolCall: acp.ToolCallUpdate, signal?: AbortSignal): Promise<boolean> {
    if (this.opts.held?.of(id)) return false;
    const { outcome } = await this.loaded(id).live.requestPermission(
      {
        sessionId: id,
        toolCall,
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      },
      signal,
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
  /** A new session has the format and prompt in its instructions. */
  private formatAtStart() {
    const settings = this.opts.replySettings?.();
    const told = settings && toldKey(settings);
    return told && told !== UNTOLD ? { replyFormatTold: told } : {};
  }

  private isCommand(id: string, text: string) {
    const own = isRemote(this.loaded(id).live.session) ? [] : (this.opts.workflowNames?.() ?? []);
    return commandOf(text, [...this.commands(id), ...own.map((name) => ({ name }))]) !== undefined;
  }

  /** The reply format the session was last told of, kept with it (see ../chain/reply-format.ts). */
  replyFormatTold(id: string) {
    return {
      get: () => this.opts.registry.get(id)?.replyFormatTold,
      set: (replyFormatTold: ToldFormat) => {
        if (this.opts.registry.get(id)) this.opts.registry.update(id, { replyFormatTold });
      },
    };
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
    if (this.opts.onHold && byAgent) throw new ConflictError("Meatspace is on hold: only the user can run a command");
    this.refuseCrashedSpaceAgent(id);
    await this.open(id);
    if (!this.isCommand(id, `/${name}`)) throw new NotFoundError(`no command /${name}`);
    await this.prompt(id, args.trim() ? `/${name} ${args.trim()}` : `/${name}`, { fromUser, byAgent });
  }

  /**
   * The sessions a restart would cut off at work: in a turn, with background work, or loading for a prompt. One that
   * waits on the user's answer isn't working: that can take all night. `kept`: whether a
   * restart leaves the agents of a host running, where they go on without this server (see `goesOn`). Those only count
   * while they start: that ends with this server.
   */
  atWork(kept: (host: string) => boolean = () => false): { id: string; doing: string }[] {
    return [...this.sessions.values()].flatMap(({ id, held, loaded, loading, briefing, turn, work }) => {
      const goesOn = () => this.goesOn(id) && kept(hostOf(this.opts.registry.get(id)));
      if (held?.running && !goesOn()) return [{ id, doing: "a turn" }];
      if (!loaded && !loading) return [];
      if (!loaded || loading || briefing) return [{ id, doing: "starting" }];
      if (goesOn()) return [];
      if (turn.current && !loaded.live.hasPending) return [{ id, doing: "a turn" }];
      return work.running.length ? [{ id, doing: "background work" }] : [];
    });
  }

  /**
   * Puts to sleep every loaded session whose last input is at least `idleMs` old (or its host's
   * own sleep time), that has no turn running and no permission request or question waiting. A turn only its hook told of
   * keeps it awake by the work it shows (see `onOwnTurn`): one that died without a word must not hold up its inbox.
   * Returns their ids. Those taken over from a server that set them up differently are loaded again, as this one would.
   */
  async sleepIdle(idleMs: number): Promise<string[]> {
    const now = this.now();
    // Another machine may not have answered at the turn's end. What it says now counts at the next check.
    for (const { s, loaded } of this.allLoaded())
      if (isRemote(loaded.live.session) && loaded.live.session.state === "idle") this.reapEnded(s, loaded.live);
    const quiet = this.allLoaded().filter(({ s, loaded }) => this.isQuiet(s, loaded));
    const idle = quiet.filter(
      ({ s, loaded: { host } }) => now - (s.lastInput ?? now) >= (this.host(host).sleepAfterMs ?? idleMs),
    );
    await Promise.all(idle.map(({ s }) => this.sleep(s.id)));
    // One after the other, as each starts a process.
    for (const { s, loaded } of quiet) {
      if (s.loaded !== loaded || !loaded.outdated || s.briefing || s.turn.current || !this.isQuiet(s, loaded)) continue;
      await this.sleep(s.id);
      await this.wake(s.id).catch((e: Error) => console.error(`agents: reloading ${s.id}: ${e.message}`));
    }
    return idle.map(({ s }) => s.id);
  }

  /** Whether nothing that needs the session's process goes on, but for a turn that only its hook told of. */
  private isQuiet(s: ManagedSession, loaded: Loaded): boolean {
    return this.isIdle(s, loaded) && !this.awaitsWakeup(s);
  }

  /** As `isQuiet`, but its agent may be waiting to be woken. */
  private isIdle(s: ManagedSession, { live, host }: Loaded): boolean {
    return (
      !s.loading &&
      live.session.state === "idle" &&
      this.hosts.get(host)?.host.machine?.connected() !== false &&
      !live.hasPending &&
      !s.work.running.length
    );
  }

  /** When a session wakes itself up, if it set that. */
  wakesAt(id: string): number | undefined {
    const s = this.sessions.get(id);
    return s && this.awaitsWakeup(s) ? s.wakesAt : undefined;
  }

  private awaitsWakeup({ wakesAt }: ManagedSession): boolean {
    return !!wakesAt && wakesAt + WAKEUP_GRACE_MS > this.now();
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
    const { loaded, loading, turn } = this.sessions.get(id) ?? {};
    if (!loaded) {
      if (loading) throw new ConflictError("the session is still loading");
      const session = this.get(id);
      if (!session) throw new NotFoundError(`no session ${id}`);
      return session;
    }
    this.refuseDisconnected(loaded.host);
    if (loaded.live.session.state !== "idle" || turn?.current || loaded.live.hasPending)
      throw new ConflictError("the session is busy: let its turn end or answer it first");
    await this.sleep(id);
    return this.get(id) as AgentSession;
  }

  /**
   * Keeps the spaces' agents from starting and loading while they're moved to `host`: what's sent to them waits in
   * their inbox. Until the function it returns is called, which has that delivered.
   */
  holdForMove(spaceIds: readonly string[], host: string, doing = "moved"): () => void {
    for (const id of spaceIds) this.moving.set(id, { host, doing });
    return () => {
      for (const id of spaceIds) this.moving.delete(id);
      for (const { id, spaceId } of this.opts.registry.list())
        if (spaceId && spaceIds.includes(spaceId)) this.emit({ type: "ready", id });
    };
  }

  private refuseMoving(spaceId: string | undefined) {
    const held = spaceId && this.moving.get(spaceId);
    if (held) throw new ConflictError(`the space is being ${held.doing} to ${held.host}`);
  }

  /** Where the session runs and as what, to put it back there with `setPlace`. */
  placeOf(id: string): SessionPlace {
    const record = this.opts.registry.get(id);
    if (!record) throw new NotFoundError(`no session ${id}`);
    const { host, cwd, mode, model, effort, handover, asleep, offered } = record;
    return { host, cwd, mode, model, effort, handover, asleep, offered };
  }

  /** Whether it was handed over without its conversation, so it's never loaded (see `continues`). */
  isLost(id: string): boolean {
    return !!this.opts.registry.get(id)?.lost;
  }

  /** Has the session, asleep, load from `place` from now on. Its transcript has to be there. */
  setPlace(id: string, place: SessionPlace) {
    // Not waited for: a machine that's gone may never answer.
    void this.sleep(id);
    // Each by name: what `place` leaves out is unset.
    const { host, cwd, mode, model, effort, handover, offered } = place;
    this.opts.registry.update(id, { host, cwd, mode, model, effort, handover, offered, asleep: true });
    const record = this.opts.registry.get(id);
    const s = this.sessions.get(id);
    if (!record || !s) return;
    s.dead = undefined;
    const live = s.asleep?.live ?? s.preview;
    s.preview = undefined;
    live?.setSession(toSession(record, "asleep"));
    s.asleep = live && { live, closed: Promise.resolve() };
  }

  /**
   * Closes the session in the agent, which stops its Claude process. It stays shown (state
   * `asleep`) until a wake or a prompt loads it again; the registry remembers it's asleep. `update`: see `renewHolder`.
   */
  private async sleep(id: string, update = false) {
    const s = this.sessions.get(id);
    if (!s?.loaded) return;
    const { live, runtime } = s.loaded;
    // Everything up to the close is synchronous, so no prompt gets in between.
    // A turn of Claude Code's own goes with its process.
    s.unload();
    // Its modes and models stay shown as they were; picking one now applies on the next load.
    this.recordOffered(live);
    live.setSession({ ...live.session, state: "asleep", background: undefined, backgroundWork: undefined });
    this.opts.registry.update(id, { asleep: true });
    this.opts.record(id, { type: "session_slept", ...(update && { update }) });
    const closed = runtime.closeSession(id).catch((e: Error) => live.addError(`closing failed: ${e.message}`));
    s.asleep = { live, closed };
    await closed;
  }

  /**
   * Ends a session: stops its agent process (cancelling a running turn and anything waiting on the
   * user) and forgets it. One still loading is ended once it has loaded (or failed to). Its
   * transcript and activity log stay on disk. `replacedBy` names a session taking over from it.
   */
  async end(id: string, { replacedBy }: { replacedBy?: string } = {}) {
    if (!this.opts.registry.get(id)) throw new NotFoundError(`no session ${id}`);
    await this.sessions.get(id)?.loading?.catch(() => undefined);
    if (!this.opts.registry.get(id)) return;
    const was = this.get(id) as AgentSession;
    const s = this.managed(id);
    const { loaded } = s;
    const shown = loaded?.live ?? s.asleep?.live ?? s.preview;
    const running = loaded?.live.session.state === "running";
    s.unload();
    this.sessions.delete(id);
    this.opts.held?.forget(id);
    this.opts.registry.remove(id);
    this.opts.record(id, {
      type: "session_ended",
      ...storedHost(hostOf(was)),
      ...(was.spaceId ? { spaceId: was.spaceId } : {}),
    });
    if (shown) {
      shown.dropPending();
      shown.setSession({ ...shown.session, state: "dead", error: "ended", modes: undefined, model: undefined });
    }
    if (loaded) {
      if (running) await loaded.runtime.cancel(id).catch(() => undefined);
      await loaded.runtime.closeSession(id).catch(() => undefined);
    }
    this.emit({ type: "ended", id, session: was, ...(replacedBy ? { replacedBy } : {}) });
  }

  /** Whether the session's agent goes on when this server stops. */
  goesOn(id: string): boolean {
    const { loaded, held } = this.sessions.get(id) ?? {};
    return !!held || (!!loaded && this.isOwnProcess(loaded.host));
  }

  /** The process that runs this machine's agents, if it's not this one. */
  get holderPid(): number | undefined {
    const here = this.hosts.get(meatspaceHost());
    return here?.own && here.attached?.attachment.pid;
  }

  private attachedHolders(): HolderClient[] {
    return [...this.hosts.values()].flatMap(({ attached }) => attached ?? []);
  }

  /** Resolves once the agents have the answers to their tool calls, or after `ms`. */
  async answersTaken(ms: number) {
    await Promise.all(this.attachedHolders().map((holder) => holder.answersTaken(ms)));
  }

  /** Before a stop: from now on tool calls wait, in the agents' holders, for the next server, and no prompt is taken. */
  takeNoMore() {
    this.stopping = true;
    for (const holder of this.attachedHolders()) holder.takeNoCalls();
  }

  /** Kills the agent processes, e.g. on server exit. Running ones are killed before this first awaits. */
  async close() {
    this.closed = true;
    const all = [...this.hosts.values()];
    for (const agents of all)
      if (agents.own) {
        agents.attached?.detach();
        agents.forgetRuntimes();
      }
    const ending = this.allLoaded().filter(({ s }) => !this.goesOn(s.id));
    // Marks the log first: background work the kill ends was lost to the stop, and a restart tells the agent so.
    for (const { s } of ending) this.opts.record(s.id, { type: "server_stopping" });
    const starting = all.flatMap((agents) =>
      CLIS.flatMap((cli) => {
        const { start, runtime } = agents.cli(cli);
        start?.abort();
        return runtime ?? [];
      }),
    );
    for (const agents of all) agents.forgetRuntimes();
    for (const { loaded } of ending) loaded.runtime.kill();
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
      wanted = isMeatspaceHost(host) && spaceId ? this.opts.spaceFolder?.(spaceId) : undefined;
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

  private async load(s: ManagedSession): Promise<LiveSession> {
    const { id } = s;
    let record = this.opts.registry.get(id);
    if (!record) return Promise.reject(new NotFoundError(`no session ${id}`));
    const { asleep } = s;
    const waking = !!asleep || !!record.asleep;
    if (record.lost) {
      this.emit({ type: "lost", id });
      // As the agent would say of a session it doesn't have (see isSessionGone).
      throw new Error("its conversation didn't come along: a new one takes its place", {
        cause: acp.RequestError.resourceNotFound(),
      });
    }
    // A wake can't start until the agent has finished closing the session.
    await asleep?.closed;
    // Resumed on the host it started on, from that host's transcript.
    const host = hostOf(record);
    const cwd = this.folderOf(record, host);
    record = this.opts.registry.get(id) ?? record;
    const cli = cliOf(record);
    const runtime = await this.ensureRuntime(host, cli);
    // Watchers of a sleeping session (or of its chat shown while loading) stay on it: it starts a
    // new epoch, still asleep until loaded.
    s.asleep = undefined;
    const { preview } = s;
    s.preview = undefined;
    // Its watchers see the loaded chat (with its mode and model put back) in one step, not the
    // chat from the log cleared first and the agent's defaults on the way.
    (asleep?.live ?? preview)?.hold();
    const live = asleep
      ? asleep.live.restart(toSession(record, "asleep"))
      : (preview?.restart(toSession(record, "idle")) ?? this.liveSession(toSession(record, "idle")));
    live.hold();
    live.showHistory(this.earlierChat(record));
    try {
      // Registered before loading, so the replayed updates reach it.
      s.loaded = { live, runtime, host, cli };
      const setup = await this.setupOf({ ...record, cwd }, host);
      const guard = this.opts.held?.guard(host, record);
      await live.replay(
        async () => {
          const { modes, model, effort } = await runtime.loadSession(id, {
            cwd,
            role: record.role && sessionRole(record.role),
            tools: this.toolsFor(host, () => id, record.spaceId),
            skillOverrides: this.opts.skillOverrides?.(),
            windowSize: record.context?.size,
            readable: this.readableOn(host),
            guard: guard?.hook,
          });
          live.setSession({
            ...live.session,
            modes,
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {}),
          });
        },
        chatFromLog(this.opts.history?.(id) ?? []),
        interruptsFromLog(this.opts.history?.(id) ?? []),
        repliesFromLog(this.opts.history?.(id) ?? []),
      );
      this.opts.record(id, { type: waking ? "session_woken" : "session_loaded" });
      if (record.asleep) this.opts.registry.update(id, { asleep: undefined });
      this.opts.registry.update(id, { guard: guard?.key });
      this.touch(id);
      // The agent restores a mode only from the last prompt, so put back the one we recorded.
      // Sessions from before modes were recorded start in the default.
      // Held, and no longer holdable: it asks before anything until the user writes.
      const asks = !!this.opts.registry.get(id)?.held && !this.opts.held?.canHold(id, { host, cwd, background: false });
      await this.startIn(live, runtime, asks ? SAFE_MODE : (record.mode ?? DEFAULT_MODE));
      if (asks) this.opts.held?.leftInAsk(id);
      else this.opts.held?.modeSet(id);
      // Likewise the model picked in the App, over the role's.
      if (record.model) await this.startOn(live, runtime, record.model);
      if (record.effort) await this.startEffort(live, runtime, record.effort);
      // The process can die while the mode is set (startIn keeps going): then it's already dead.
      if (s.loaded?.live !== live) throw new Error(live.session.error ?? "the agent process died");
      live.release();
      this.recordOffered(live);
      this.recordReady(id, host, setup);
      this.shareModels(id, hostOf(record));
      if (asleep) this.setState(live, "idle");
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (s.loaded?.live === live) s.unload();
      // If the agent did load it, don't leave its Claude process running.
      void runtime.closeSession(id).catch(() => undefined);
      // A failed wake leaves it asleep, with the error shown.
      if (waking) {
        // Back to the chat from the log: the failed load cleared it, or replayed only part of it.
        live.restart(toSession(record, "asleep")).showHistory(this.loggedChat(record));
        live.setSession({ ...toSession(record, "asleep"), error: message });
        s.asleep = { live, closed: Promise.resolve() };
      } else if (preview) {
        // Its watchers keep the chat from the log, with why it couldn't load; or, waiting for a
        // login, as it was, for the load after the login to take over.
        live.restart(toSession(record, "idle")).showHistory(this.loggedChat(record));
        if (isAuthRequired(e)) s.preview = live;
        else live.setSession({ ...toSession(record, "dead"), error: message });
      }
      live.release();
      // Recorded after the chat is rebuilt: the session shows this error itself, not in its chat.
      this.opts.record(id, { type: "error", message: `${waking ? "wake" : "load"} failed: ${message}` });
      // Not loadable (e.g. a restart came before the agent wrote its transcript): crashed, not idle, so it shows as
      // broken, takes no more messages silently and can be restarted. A login or an offline host is waited out instead.
      if (!waking && !isAuthRequired(e) && !(e instanceof HostError)) {
        const crash = { at: new Date(this.now()).toISOString() };
        s.dead = { error: message, crash };
        this.opts.record(id, { type: "session_crashed", reason: message });
        this.emit({ type: "crashed", id, reason: message, running: false, ...(isSessionGone(e) && { gone: true }) });
      } else if (waking && isSessionGone(e)) {
        // Slept before its first turn wrote a transcript: it can never wake, so its space takes a new conversation.
        this.emit({ type: "crashed", id, reason: message, running: false, gone: true });
      }
      throw e;
    }
    s.dead = undefined;
    this.emit({ type: "ready", id });
    return live;
  }

  /** From here on a server after this one can take the session over. */
  private recordReady(id: string, host: string, setup: string | undefined) {
    const { own, attached: holder } = this.agentsOn(host);
    if (own && holder) this.opts.record(id, { type: "session_ready", holder: holder.holder, ...(setup && { setup }) });
  }

  /** Which tools, hooks and instructions the session gets if it's loaded now, where it may be taken over later. */
  private async setupOf(
    { role, cwd, cli, spaceId }: Pick<AgentSession, "cli" | "spaceId"> & { cwd: string; role?: SessionRecord["role"] },
    host: string,
  ): Promise<string | undefined> {
    if (!this.isOwnProcess(host)) return undefined;
    const params = this.cliOn(host, cliOf({ cli })).sessionParams({
      cwd,
      role: role && sessionRole(role),
      tools: !!this.opts.tools,
      skillOverrides: this.opts.skillOverrides?.(),
      readable: this.readableOn(host),
      // Which flag file it reads is each session's own: only that it has the hook counts.
      guard: this.opts.held && isMeatspaceHost(host) ? { command: process.execPath, args: [] } : undefined,
    });
    const tools = await this.toolsFor(host, () => undefined, spaceId)?.described?.();
    return createHash("sha256")
      .update(JSON.stringify([params, tools]))
      .digest("hex")
      .slice(0, 16);
  }

  /** Whether the host's agents run in a process of their own, which goes on without this one. */
  private isOwnProcess(host: string): boolean {
    return !!this.hosts.get(host)?.own;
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
    live.showHistory(this.loggedChat(record));
    const commands = record.offered?.commands;
    if (commands?.length) live.applyUpdate({ sessionUpdate: "available_commands_update", availableCommands: commands });
    return live;
  }

  /**
   * The tools of the session `id()` names once it's known. `spaceId`: its space, which its level can come from before
   * the session exists.
   */
  private toolsFor(host: string, id: () => string | undefined, spaceId?: string): ToolsHandler | undefined {
    // Claude lists the tools while the session is being created, before it has an id; a tool
    // call can only come after (in a turn), when it has one.
    return this.opts.tools?.(
      () => {
        const sessionId = id();
        if (!sessionId) throw new Error("the session hasn't started yet");
        return sessionId;
      },
      host,
      spaceId,
    );
  }

  private emit(e: AgentEvent) {
    if (e.type === "turn_end") {
      const { type: _, id, reply, ...end } = e;
      this.opts.record(id, { type: "turn_telling", ...end, ...(reply !== undefined && { replied: true }) });
    }
    if (this.held) this.held.push(e);
    else this.tell(e);
  }

  /** Everyone hears of it. A turn's end that the log doesn't say they have is told again by the next server. */
  private tell(e: AgentEvent) {
    for (const listener of this.listeners) {
      try {
        listener(e);
      } catch (err) {
        console.error("agent event listener:", err);
      }
    }
    if (e.type === "turn_end") this.opts.record(e.id, { type: "turn_told" });
  }

  /**
   * Handles an event of `holder`'s. What it has the session record is written at once, with the event, and only then
   * does anyone hear of it: what they do about it can count on the log.
   */
  private handling(holder: HolderClient, event: SessionEvent, handle: () => void) {
    const { session, n } = event;
    // Another machine's word goes only for its own sessions; one that's just being made has no record yet.
    const record = this.opts.registry.get(session);
    if (record && hostOf(record) !== holder.host) {
      // Whoever sent it a command still waits for that.
      if (event.type === "done") holder.done(event);
      return holder.confirm(session, n);
    }
    const outer = this.held;
    const held = outer ?? [];
    this.held = held;
    let logged = true;
    // One that can't be handled is passed over: it would fail again at every start.
    const handled = () => {
      try {
        handle();
      } catch (e) {
        console.error(`agents: handling event ${n} of ${session} failed:`, e);
      }
    };
    try {
      if (this.opts.handling) logged = this.opts.handling(session, { holder: holder.holder, n }, handled);
      else handled();
    } finally {
      this.held = outer;
      if (!outer) for (const e of held) this.tell(e);
    }
    const loaded = this.sessions.get(session)?.loaded;
    // The next server handles it again if the log couldn't be written.
    if (!logged) return;
    if (loaded) loaded.handled = n;
    if (!this.needsEvents(session)) holder.confirm(session, n);
  }

  /** Whether a server that took over now would need the session's events so far: the log doesn't have all of its turn or message. */
  private needsEvents(id: string): boolean {
    const s = this.sessions.get(id);
    if (!s?.loaded || s.loaded.live.isReplaying) return false;
    return !!s.turn.current || !!this.opts.messageOpen?.(id);
  }

  /** A live session that records its activity under its id. */
  private liveSession(session: AgentSession): LiveSession {
    const record = (input: ActivityInput) => {
      this.opts.record(session.id, input);
      if (input.type === "permission_request") this.emit({ type: "waiting", id: session.id, text: input.title ?? "" });
      if (input.type === "question_request")
        this.emit({ type: "waiting", id: session.id, text: input.message, form: true });
    };
    const nameOf = (address: string) => this.opts.nameOf?.(session, address);
    return new LiveSession(session, record, this.managed(session.id).turn, nameOf);
  }

  private loaded(id: string): Loaded {
    const { loaded, loading, asleep } = this.sessions.get(id) ?? {};
    if (asleep) throw new ConflictError("session is asleep");
    if (!loaded || loading) throw new ConflictError("session is not loaded");
    return loaded;
  }

  /** Records input to the session now, which keeps it awake. */
  private touch(id: string) {
    const s = this.sessions.get(id);
    if (s) s.lastInput = this.now();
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
    if (cli === "codex" && !isMeatspaceHost(host) && !machine?.codex)
      throw new ConflictError(`Codex runs on this machine and on ones with the Meatspace client, not on ${host}`);
    if (machine) return () => machine.spawn(cli);
    const chosen = cli === "claude" ? command : this.opts.codex?.command;
    if (!chosen) throw new ConflictError(`nothing starts ${AGENT_CLIS[cli]} on ${host}`);
    return () => spawnAgent(chosen);
  }

  /** What the agent CLIs on another machine keep there about their sessions; HostError if it has no client to ask. */
  recordsOn(host: string): MachineRecords {
    const records = this.hosts.get(host)?.host.machine?.records;
    if (!records) throw new HostError(`what ran in the background is only known on ${host}`);
    return records;
  }

  /** A turn started now would wait at its first hook, and be cut off. */
  private refuseStopping() {
    if (this.stopping) throw new ConflictError("Meatspace is restarting: send it again in a moment");
  }

  /** Fails (HostError) while the host's client isn't connected: what's sent then would wait there unseen. */
  private refuseDisconnected(host: string) {
    // One that was let go is woken by what needs it.
    if (this.hosts.get(host)?.host.machine?.connected() === false && !this.asleep(host))
      throw new HostError(`${host}'s client isn't connected`);
  }

  /**
   * The host's client connected or went. Its agent process goes on without it, so its sessions stay as they are and
   * are only offline; `host_up` follows once they can take messages again.
   */
  async machineChanged(host: string) {
    const agents = this.agentsOn(host);
    const { machine } = agents.host;
    if (!machine) return;
    if (machine.asleep?.()) {
      // Let go, or not ready yet: it says so again once it is.
      agents.rested = true;
      return;
    }
    if (!machine.connected()) {
      agents.clientGone = machine.error?.() ?? `${host}'s client isn't connected`;
      return;
    }
    if (agents.isUp && !agents.rested) return;
    agents.rested = false;
    if (agents.own && !agents.attached) {
      // From here on, what keeps its agents from being reached isn't the client.
      agents.clientGone = undefined;
      await this.holderOf(agents);
      if (!agents.running) await this.reach(host);
      return;
    }
    if (agents.own) await agents.own.settled?.();
    else await this.cutOffHeld(agents);
    // One that ended meanwhile has crashed by then, or lost its sessions (see onExit).
    for (const of of CLIS.map((cli) => agents.cli(cli)))
      if (await of.runtime?.catch(() => undefined)) await of.process?.settled?.();
    // It may have gone again meanwhile.
    if (!this.hosts.get(host)?.host.machine?.connected()) return;
    agents.clientGone = undefined;
    if (!agents.running) return this.reach(host);
    this.emit({ type: "host_up", host });
  }

  /**
   * The host's agent process for `cli`, started if it isn't running. A start that fails is tried again next
   * time.
   */
  private ensureRuntime(host: string, cli: AgentCliId = "claude"): Promise<Runtime> {
    // A machine that connects now, say, would have its sessions loaded only to be killed.
    if (this.closed) return Promise.reject(new HostError("Meatspace is stopping"));
    const waking = this.wakeHost(host);
    if (waking) return waking.then(() => this.ensureRuntime(host, cli));
    const agents = this.agentsOn(host);
    try {
      this.refuseDisconnected(host);
    } catch (e) {
      agents.clientGone = (e as Error).message;
      return Promise.reject(e);
    }
    // It may have one of those that went on.
    if (agents.own && !agents.attached) return this.holderOf(agents).then(() => this.ensureRuntime(host, cli));
    const of = agents.cli(cli);
    if (of.runtime) return of.runtime;
    // Says now what keeps it from starting there.
    this.spawnerOf(host, cli);
    const driver = this.cliOn(host, cli);
    const start = new AbortController();
    of.start = start;
    const started: Promise<Runtime> = this.holderOf(agents)
      .then((holder) =>
        Runtime.start(
          holder,
          this.handlersFor(agents, cli, holder, () => started),
          driver,
          {
            signal: start.signal,
            env: agents.own?.env?.(cli, holder.attachment.packages),
          },
        ),
      )
      .finally(() => {
        if (of.start === start) of.start = undefined;
      })
      .then(
        (runtime) => {
          // Stopped while it started (its host removed): it's no longer the host's.
          if (of.runtime !== started) {
            runtime.kill();
            throw new HostError(`machine ${host} was removed`);
          }
          of.startError = undefined;
          of.up = true;
          this.emit({ type: "host_up", host });
          return runtime;
        },
        (e: Error) => {
          if (of.runtime === started) of.runtime = undefined;
          of.startError = e.message;
          throw new HostError(`couldn't start the agent on ${host}: ${e.message}`);
        },
      );
    of.runtime = started;
    return started;
  }

  /** What an adapter's agents say and ask goes to; `runtime` gives the one it is. */
  private handlersFor(
    agents: HostAgents,
    cli: AgentCliId,
    holder: HolderClient,
    runtime: () => Promise<Runtime>,
  ): RuntimeHandlers {
    const { name: host } = agents;
    return {
      event: (event, handle) => this.handling(holder, event, handle),
      // Each process can only reach the sessions it hosts.
      update: ({ sessionId, update }) => this.onUpdate(host, cli, sessionId, update),
      request: (sessionId, request, ask) => {
        const loaded = this.loadedOn(host, cli, sessionId);
        const refused = loaded && this.refusal(sessionId, ask);
        if (refused) return loaded.runtime.answer(sessionId, request, refused);
        if (loaded)
          return loaded.live.showRequest(request, ask, (answer) => loaded.runtime.answer(sessionId, request, answer));
        // Nobody could answer it.
        holder.send({
          type: "answer",
          session: sessionId,
          request,
          answer: ask.kind === "question" ? { action: "cancel" } : { outcome: { outcome: "cancelled" } },
        });
      },
      ended: (sessionId, command, end) => {
        const loaded = this.loadedOn(host, cli, sessionId);
        const s = this.managed(sessionId);
        const turn = s.turn.current;
        if (loaded && turn?.kind === "prompted" && turn.command === command) this.promptEnded(s, loaded, turn, end);
      },
      steered: (sessionId, command, end) => {
        const loaded = this.loadedOn(host, cli, sessionId);
        if (loaded) this.steerKnown(sessionId, loaded, command, end);
      },
      settled: (sessionId, request, answer) => this.liveOn(host, cli, sessionId)?.agentSettled(request, answer),
      exit: (exit) => this.onExit(agents, cli, runtime(), exit),
    };
  }

  /** The loaded session `id`, if it's on `host` and runs on `cli`. */
  private loadedOn(host: string, cli: AgentCliId, id: string): Loaded | undefined {
    const loaded = this.sessions.get(id)?.loaded;
    return loaded?.host === host && loaded.cli === cli ? loaded : undefined;
  }

  private liveOn(host: string, cli: AgentCliId, id: string): LiveSession | undefined {
    return this.loadedOn(host, cli, id)?.live;
  }

  /**
   * Moves a machine's agents to the new version of what runs them that is installed, if none of them is at anything
   * right now; else gives undefined. `end` ends the process they're in, whose unit then starts the new one. Their
   * sessions are put to sleep first, and whatever needs one meanwhile waits for the new process to load it.
   * A wakeup that an agent set before `since` is waited for. One set later isn't, or an agent that has itself woken
   * again and again would never let this happen: `lost` are those. `renewed` rejects if the new process doesn't answer.
   */
  renewHolder(
    host: string,
    since: number,
    end: (pid: number) => Promise<void>,
  ): { lost: LostWakeup[]; renewed: Promise<void> } | undefined {
    const agents = this.agentsOn(host);
    const old = agents.attached;
    if (!agents.own || !old || old.isBusy || this.stopping || this.closed) return undefined;
    // Its update waits until the machine is next up.
    if (agents.host.machine?.connected() === false) return undefined;
    if (agents.isStarting) return undefined;
    const isHere = ({ id }: ManagedSession) => hostOf(this.opts.registry.get(id)) === host;
    if ([...this.sessions.values()].some((s) => (s.loading || s.briefing) && isHere(s))) return undefined;
    const here = this.allLoaded().filter(({ loaded }) => loaded.host === host);
    const holdsUp = ({ s, loaded }: (typeof here)[number]) =>
      s.turn.current || !this.isIdle(s, loaded) || (this.awaitsWakeup(s) && !(s.wakeSetAt && s.wakeSetAt >= since));
    if (here.some(holdsUp)) return undefined;
    const lost = here.flatMap(({ s: { id } }) => {
      const at = pendingWakeup(this.opts.history?.(id) ?? []);
      return at ? [{ id, at }] : [];
    });
    // All of it is synchronous until the new one is what everybody gets, so nothing starts in the old one.
    const closed = Promise.all(here.map(({ s }) => this.sleep(s.id, true)));
    agents.forgetRuntimes();
    agents.attached = undefined;
    const ended = Promise.race([closed, new Promise((r) => setTimeout(r, CLOSE_ALL_MS).unref())])
      .then(() => end(old.attachment.pid))
      // One that couldn't be ended takes no other server while it has this one.
      .finally(() => old.detach());
    return { lost, renewed: this.attachTo(agents, ended).then(() => this.comeBack(agents)) };
  }

  /** What runs the host's agents. */
  private holderOf(agents: HostAgents): Promise<HolderClient> {
    return agents.holder ?? this.attachTo(agents);
  }

  /** Has a host's agents run again after what ran them ended. */
  private comeBack(agents: HostAgents) {
    if (this.closed) return;
    const back = agents.host.machine ? this.machineChanged(agents.name) : this.holderOf(agents);
    back.catch((e) => console.error(`agents: ${agents.name}: ${(e as Error).message}`));
  }

  /**
   * Attaches to what runs a host's agents, once `after` has resolved: to what goes on without this server, where there's
   * such a thing, not before the server goes on; else to a holder in this process. Whatever is there is taken over,
   * whenever that is.
   */
  private attachTo(agents: HostAgents, after?: Promise<void>): Promise<HolderClient> {
    const { name: host, own } = agents;
    const forget = () => {
      if (agents.holder !== holder) return;
      agents.holder = undefined;
      agents.attached = undefined;
    };
    const lost = () => {
      if (agents.holder !== holder) return;
      forget();
      // Its machine starts another. Once everyone has heard that this one is gone.
      queueMicrotask(() => this.comeBack(agents));
    };
    const inHere = () =>
      new Holder((cli) => {
        const process = this.spawnerOf(host, cli)();
        agents.cli(cli).process = process;
        return process;
      });
    const start = async () => {
      await after;
      if (own) await this.going.gone;
      return HolderClient.attach(own ?? inHere(), host, lost);
    };
    const holder: Promise<HolderClient> = start().then(
      (client) => {
        // The server stopped, or the host is reached another way, before it came to this.
        if (this.closed || agents.holder !== holder) {
          client.detach();
          throw new HostError(`the agents on ${host} were let go`);
        }
        agents.holderError = undefined;
        agents.attached = client;
        if (this.stopping) client.takeNoCalls();
        try {
          this.takeOver(agents, client);
        } catch (e) {
          // Whoever needs an agent next attaches anew, so nothing may be left that goes by this one.
          client.detach();
          forget();
          for (const { s, loaded } of this.allLoaded()) {
            if (loaded.host !== host) continue;
            // Whoever attaches next takes it over, or finds that it's gone.
            s.held = { running: !!s.turn.current && s.turn.current.kind !== "hook" };
            s.unload();
          }
          agents.forgetRuntimes();
          throw e;
        }
        return client;
      },
      (e: Error) => {
        // Tried again by whoever needs an agent, and by checkHosts.
        if (agents.holder === holder) agents.holderError = e.message;
        forget();
        throw new HostError(e.message);
      },
    );
    agents.holder = holder;
    return holder;
  }

  /**
   * At the start: the sessions that the server before this one left running, by the log, whatever machine they're on.
   * Until that's attached to nobody knows whether they went on, so they're shown as the log has them.
   */
  private holdLeft() {
    for (const { id } of this.opts.registry.list()) {
      const log = this.logOf(id);
      if (!readyIn(log)) continue;
      const turn = new TurnTracker(() => undefined);
      rebuild(log, turn);
      this.managed(id).held = { running: !!turn.current && turn.current.kind !== "hook" };
    }
  }

  /** The session's log; as if it had none if it can't be read, which is no reason to do without every other session. */
  private logOf(id: string): readonly ActivityEvent[] {
    try {
      return this.opts.history?.(id) ?? [];
    } catch (e) {
      console.error(`agents: ${id}'s log can't be read:`, e);
      return [];
    }
  }

  /** The sessions a server before this one left running that aren't taken over yet, nor known to be gone. */
  left(): string[] {
    return [...this.sessions.values()].flatMap(({ id, held }) => (held ? [id] : []));
  }

  /**
   * Once everyone who hears of the agents listens: those that went on without a server are taken over (`went_on`), each
   * host's as it's reached, and the rest are cut off. Resolves once that's done for the hosts that are always there;
   * another machine may be off or asleep.
   */
  async goOn(): Promise<void> {
    this.going.go();
    const there = [...this.hosts.values()].filter(({ host }) => !host.machine);
    await Promise.all(
      there.map((agents) =>
        agents.own
          ? this.holderOf(agents).catch((e: Error) => console.error("agents:", e.message))
          : this.cutOffHeld(agents),
      ),
    );
    // Theirs was removed.
    this.cutOff(this.unhold((host) => !this.hosts.has(host)));
  }

  /** What went on without a server is taken over: what it said meanwhile is handled, and what it never got is sent. */
  private takeOver(agents: HostAgents, holder: HolderClient) {
    const { name, own } = agents;
    this.opts.holderAttached?.(name, holder.openCalls);
    const { ids, goOn } = this.adopt(agents, holder);
    const cutOff = own ? this.unhold((host) => host === name) : [];
    this.each([...goOn, () => holder.begin()]);
    if (own && agents.isUp) this.emit({ type: "host_up", host: name });
    for (const id of ids) this.emit({ type: "went_on", id });
    this.cutOff(cutOff);
  }

  private each(goOn: (() => void)[]) {
    for (const next of goOn) {
      try {
        next();
      } catch (e) {
        console.error("agents: going on with a session failed:", e);
      }
    }
  }

  /** Nothing goes on without this server on the host (any more), so none that a server before this one left there did. */
  private async cutOffHeld({ name }: HostAgents) {
    await this.going.gone;
    this.cutOff(this.unhold((host) => host === name));
  }

  private cutOff(ids: string[]) {
    for (const id of ids) this.emit({ type: "cut_off", id, fromLastRun: true });
  }

  /** The sessions that are still held on such a host didn't go on: gives their ids. */
  private unhold(on: (host: string) => boolean): string[] {
    return [...this.sessions.values()].flatMap((s) => {
      const record = s.held && this.opts.registry.get(s.id);
      if (!record || !on(hostOf(record))) return [];
      s.held = undefined;
      this.opts.record(s.id, { type: "server_stopping" });
      return [s.id];
    });
  }

  private adopt(agents: HostAgents, holder: HolderClient): { ids: string[]; goOn: (() => void)[] } {
    const { name: host } = agents;
    const { snapshot, events } = holder.attachment;
    const runtimes = new Map<string, Runtime>();
    for (const { adapter, cli, ready } of snapshot.adapters) {
      const of = agents.cli(cli);
      // One that was still starting has no sessions.
      if (!ready || of.runtime) {
        holder.stopAdapter(adapter);
        continue;
      }
      const handlers = this.handlersFor(agents, cli, holder, () => started);
      const runtime = Runtime.takeOver(holder, adapter, handlers, this.cliOn(host, cli));
      const started = Promise.resolve(runtime);
      of.runtime = started;
      of.up = true;
      runtimes.set(adapter, runtime);
    }
    const eventsOf = new Map<string, SessionEvent[]>();
    for (const e of events) {
      const those = eventsOf.get(e.session);
      if (those) those.push(e);
      else eventsOf.set(e.session, [e]);
    }
    const there = new Set(snapshot.sessions.map((s) => s.session));
    // Those whose adapter ended meanwhile: all that's left of them is what they said until then.
    const ended: Snapshot["sessions"] = [...eventsOf].flatMap(([session, [first]]) =>
      first && !there.has(session) ? [{ session, adapter: first.adapter, n: 0, tools: [], running: [] }] : [],
    );
    const ids: string[] = [];
    const goOn: (() => void)[] = [];
    for (const session of [...snapshot.sessions, ...ended]) {
      const { session: id } = session;
      const events = eventsOf.get(id) ?? [];
      const record = this.opts.registry.get(id);
      const log = this.logOf(id);
      const known = record && this.isLeft(record, host) && !session.loading && readyIn(log, holder.holder);
      const running = runtimes.get(session.adapter);
      const runtime =
        running ??
        (known && !there.has(id)
          ? Runtime.takeOver(
              holder,
              session.adapter,
              this.handlersFor(agents, cliOf(record), holder, () =>
                Promise.reject(new Error("the agent process died")),
              ),
              this.cliOn(host, cliOf(record)),
            )
          : undefined);
      if (known && runtime) {
        try {
          goOn.push(this.adoptSession({ agents, record, log, holder, runtime, session, events }));
          ids.push(id);
          continue;
        } catch (e) {
          // It's resumed like one that a restart cut off.
          console.error(`agents: taking over ${id} failed:`, e);
          this.managed(id).unload();
        }
      }
      // Nobody knows it, or it was still being made or loaded.
      if (there.has(id)) void running?.closeSession(id).catch(() => undefined);
      const last = events.at(-1);
      if (last) holder.confirm(id, last.n);
    }
    return { ids, goOn };
  }

  /** Whether a server before this one left the session on `host`, and nobody has taken it over yet. */
  private isLeft(record: SessionRecord, host: string): boolean {
    return hostOf(record) === host && !!this.sessions.get(record.id)?.held;
  }

  /** Has a session as it was with the server before this one; gives what's to be done for it as it goes on. */
  private adoptSession({
    agents,
    record,
    log,
    holder,
    runtime,
    session,
    events,
  }: {
    agents: HostAgents;
    record: SessionRecord;
    log: readonly ActivityEvent[];
    holder: HolderClient;
    runtime: Runtime;
    session: Snapshot["sessions"][number];
    events: SessionEvent[];
  }): () => void {
    const { id } = record;
    const { name: host } = agents;
    const cli = cliOf(record);
    const s = this.managed(id);
    const { work, from, wakesAt, wakeSetAt } = rebuild(log, s.turn);
    s.work = work;
    s.wakesAt = wakesAt;
    s.wakeSetAt = wakeSetAt;
    // Who watches its chat from the log sees what's missing of it in one step.
    const { preview } = s;
    s.preview = undefined;
    preview?.hold();
    const live = preview?.restart(toSession(record, "idle")) ?? this.liveSession(toSession(record, "idle"));
    live.hold();
    live.showHistory(this.earlierChat(record));
    const commands = record.offered?.commands;
    if (commands?.length) live.applyUpdate({ sessionUpdate: "available_commands_update", availableCommands: commands });
    const last = log.findLast((e) => e.type === "prompt" && !e.steering);
    const loaded: Loaded = {
      live,
      runtime,
      host,
      cli,
      handled: lastLogged(log, holder.holder),
      // It may have its own level back already; setting that again does no harm.
      lowered: last?.type === "prompt" && !!last.fast,
      steers: new Map(openSteers(log, from).map((e) => [e.command, e])),
    };
    s.loaded = loaded;
    runtime.adopt(
      id,
      session.tools,
      this.toolsFor(host, () => id, this.opts.registry.get(id)?.spaceId),
    );
    const handlers = this.handlersFor(agents, cli, holder, () => Promise.resolve(runtime));
    const showRequest = (request: string, ask: AgentRequest) => {
      const refused = this.refusal(id, ask);
      if (refused) return runtime.answer(id, request, refused);
      live.showRequest(request, ask, (answer) => runtime.answer(id, request, answer));
    };
    const shown: RuntimeHandlers = {
      ...handlers,
      update: ({ update }) => live.applyUpdate(update),
      request: (_, request, ask) => showRequest(request, ask),
      settled: (_, request, answer) => live.agentSettled(request, answer),
      ended: () => undefined,
      steered: () => undefined,
    };
    const { dropped } = session;
    const left = showAsLogged(live, { log, from, holder: holder.holder }, { events, dropped }, (e) =>
      runtime.handle(e, shown),
    );
    // What waits still, of which the log doesn't have all; one that isn't in the log comes with its event.
    for (const { request, session: of, ...ask } of holder.attachment.snapshot.requests)
      if (of === id && !live.isPending(request) && !left.some((e) => e.type === "request" && e.request === request))
        live.resume(() => showRequest(request, runtime.asked(ask as AgentRequest)));
    const turn = s.turn.current;
    const running = turn && turn.kind !== "hook";
    live.setSession({ ...live.session, ...work.shown, state: running ? "running" : "idle" });
    live.showOwnTurn(s.turn.hooked);
    live.release();
    s.held = undefined;
    this.touch(id);
    const untold = untoldEnd(log, id);
    void this.setupOf(record, host)
      .then((setup) => {
        loaded.outdated = log.findLast((e) => e.type === "session_ready")?.setup !== setup;
      })
      .catch((e) => console.error("agents: comparing a session's tools:", e));
    return () => {
      if (untold) this.tell(untold);
      for (const e of left) {
        if (e.type === "gone") this.handling(holder, e, () => this.emit(this.lose(s, loaded, e)));
        else handlers.event(e, () => runtime.handle(e, handlers));
      }
      const goesOn = s.loaded === loaded;
      this.steerAgain(id, loaded, goesOn && !!turn && s.turn.current === turn);
      // It ended.
      if (!goesOn) return;
      if (loaded.handled && !this.needsEvents(id)) runtime.confirm(id, loaded.handled);
      if (turn?.kind === "prompted" && turn.command && neverSent(turn.command, session, events))
        this.sendAgain(s, loaded, turn, turn.command);
      if (turn?.kind === "own" && !turn.worked) this.endIfBare(s, live, turn);
      if (!s.turn.current) void this.restoreEffort(id, loaded);
      // Picked just as the server stopped.
      // One an older version left in Ask stays there until it has the hook.
      if (record.held?.inAsk) return;
      const mode = record.mode ?? DEFAULT_MODE;
      const changed = left.some((e) => e.type === "update" && e.update.update.sessionUpdate === "current_mode_update");
      if (!changed && this.cliOn(host, cli).agentModeId(mode) !== session.mode)
        void runtime.setMode(id, mode).catch((e: Error) => live.addError(`setting the mode failed: ${e.message}`));
    };
  }

  /** Sends the prompt of a turn that the log has but the agent never got, as the server before this one ended first. */
  private sendAgain(s: ManagedSession, loaded: Loaded, turn: PromptedTurn, command: string) {
    const { id } = s;
    const { live, runtime } = loaded;
    const { text } = turn;
    const context = [...this.contextFor(loaded, id, text), ...conversationBlocks(!!turn.conversation)];
    const prompt: acp.ContentBlock[] = [...context, { type: "text", text }];
    const done = (end: PromptEnd) => this.promptEnded(s, loaded, turn, end);
    void Promise.resolve(turn.fast ? this.setTurnEffort(id, loaded, turn) : undefined).then(
      () => {
        if (turn.stopped) done({ stopReason: "cancelled" });
        else runtime.prompt(id, prompt, done, command);
      },
      (error: Error) => done({ error }),
    );
    const { handover } = live.session;
    if (!handover || !text.includes(handover)) return;
    this.opts.registry.update(id, { handover: undefined });
    live.setSession({ ...live.session, handover: undefined });
  }

  private onUpdate(host: string, cli: AgentCliId, sessionId: string, received: acp.SessionUpdate) {
    const live = this.liveOn(host, cli, sessionId);
    if (!live) return;
    const tool = received.sessionUpdate === "tool_call_update" ? live.toolName(received.toolCallId) : undefined;
    const update = tool ? withToolName(received, tool) : received;
    const s = this.managed(sessionId);
    if (!live.isReplaying && isCompacted(update) && this.cliFor(cli).needsContext) {
      const text = this.opts.context?.compacted(sessionId);
      if (text) void this.addContext(sessionId, text);
    }
    // Replayed history was logged when it happened.
    const activity = live.isReplaying ? undefined : activityOf(update, !!live.session.modes, (t) => live.toolTitle(t));
    if (activity) this.opts.record(sessionId, activity);
    if (activity?.type === "background_task") this.trackBackground(s, live, activity);
    if (!live.isReplaying) this.trackUnreported(s, live, update);
    const wakesIn = live.isReplaying ? undefined : wakeupOf(update);
    if (wakesIn !== undefined) {
      s.wakeSetAt = this.now();
      s.wakesAt = s.wakeSetAt + wakesIn;
      this.opts.record(sessionId, { type: "wakeup_set", at: new Date(s.wakesAt).toISOString() });
    }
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
      const lowered = s.loaded?.lowered;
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
    if (!live.isReplaying) this.onOwnTurn(s, live, update);
  }

  private trackBackground(s: ManagedSession, live: LiveSession, change: BackgroundTask) {
    s.work.apply(change);
    const { shown } = s.work;
    if (live.session.background !== shown.background || change.state === "running")
      live.setSession({ ...live.session, ...shown });
  }

  /** Follows the background work whose start or end the adapter doesn't report as such. */
  private trackUnreported(s: ManagedSession, live: LiveSession, update: acp.SessionUpdate) {
    for (const change of s.work.changesIn(update)) {
      this.opts.record(s.id, change);
      this.trackBackground(s, live, change);
    }
  }

  /**
   * The ACP updates may not say that a subagent ended (its notice is attached to a turn, or the turn that takes its
   * report names it differently), so at the end of a turn the transcript, which always has the notice, settles it.
   */
  private reapEnded(s: ManagedSession, live: LiveSession) {
    const { id } = s;
    const open = s.work.running;
    if (!open.length) return;
    // Another host's transcripts are there; a file here by its id would be someone else's.
    const asked = isRemote(live.session)
      ? this.hosts.get(hostOf(live.session))?.host.machine?.records.endedTasks(id, open)
      : this.opts.notices?.(id).then((notices) => endedAmong(open, notices));
    // Not waited for, so it can't hold up the turn's end. What can't be told now is asked again at the next turn's end,
    // or, of another machine, by the sleep check.
    void asked?.then(
      ({ ended }) => {
        if (s.loaded?.live === live) this.endTasks(s, live, ended);
      },
      (e: Error) => {
        if (!isRemote(live.session)) console.error(`agents: reading which tasks of ${id} ended:`, e.message);
      },
    );
  }

  /** Ends those of the session's open background tasks that are among `ended`. */
  private endTasks(s: ManagedSession, live: LiveSession, ended: readonly string[]) {
    for (const taskId of new Set(ended)) {
      if (!s.work.has(taskId)) continue;
      const change: BackgroundTask = { type: "background_task", taskId, state: "completed" };
      this.opts.record(s.id, change);
      this.trackBackground(s, live, change);
    }
  }

  /** A turn Claude Code starts by itself runs the session like a prompt's, and gives the space new updates. */
  private onOwnTurn(s: ManagedSession, live: LiveSession, update: acp.SessionUpdate) {
    const { id, turn } = s;
    const driver = this.cliFor(s.loaded?.cli ?? "claude");
    const { own } = turn;
    const change = driver.turnChange(update, own?.taskId);
    if (!change) {
      if (!WORK_UPDATES.has(update.sessionUpdate)) return;
      if (own) own.worked = true;
      if (turn.current?.kind === "hook") this.touch(id);
      return;
    }
    if (change.type === "start") {
      if (live.session.state !== "idle" || !this.mayTakeTurn(live)) return;
      const started = turn.startOwn(change.taskId);
      // Logged so that a restart cutting the turn off is noticed (it has no prompt in the log); its end closes it.
      this.opts.record(id, { type: "background_task", taskId: change.taskId, state: "running", taskType: "turn" });
      this.touch(id);
      this.setState(live, "running");
      this.emit({ type: "turn_start", id });
      // Only Claude Code reports turns that never run; with no hook, a briefing is put into the turn here.
      if (!driver.needsContext) return this.endIfBare(s, live, started);
      void this.autonomousBriefing(id).then((text) => {
        if (text) return this.addContext(id, text);
      });
      return;
    }
    if (own)
      this.endOwnTurn(
        s,
        live,
        own,
        change.failed ? "error: the turn Claude Code started failed" : "end_turn",
        !!backgroundTaskOf(update),
      );
  }

  /**
   * The adapter reports a turn for a "stopped" notice written on load (background work a restart killed), though Claude
   * Code runs no model turn for it, so nothing ever ends it and the session stays running, its inbox undelivered. Its
   * start update looks like a real turn's, whatever its description, but a real turn shows work within moments: one
   * that shows none after the grace is that bare notice, and ends here, whatever made the session load.
   */
  private endIfBare(s: ManagedSession, live: LiveSession, turn: OwnTurn) {
    setTimeout(() => {
      if (s.turn.current !== turn || turn.worked) return;
      this.endOwnTurn(s, live, turn, "end_turn");
    }, this.opts.autonomousGraceMs ?? AUTONOMOUS_GRACE_MS).unref();
  }

  /** Its end goes in the log too, so a restart doesn't count it as cut off; `logged`: the update that told of it already did. */
  private endOwnTurn(s: ManagedSession, live: LiveSession, turn: OwnTurn, stopReason: string, logged = false) {
    const { id } = s;
    const failed = stopReason.startsWith("error");
    const state = failed ? "failed" : stopReason === "cancelled" ? "stopped" : "completed";
    if (!logged) this.opts.record(id, { type: "background_task", taskId: turn.taskId, state });
    const reply = s.turn.end();
    this.noteLimit(id, () => {
      if (failed) this.noteSelfTurnFailed(id, live);
      // A bare notice (no work) isn't a turn since the cut-off.
      else if (turn.worked) this.clearLimitCutOff(id);
    });
    this.touch(id);
    this.reapEnded(s, live);
    const ended = live.endTurn(stopReason, reply);
    this.setState(live, "idle");
    this.emit({ type: "turn_end", id, stopReason, fromUser: false, update: true, ...ended });
    // Not always within an event, whose handling would confirm them.
    const { loaded } = s;
    if (loaded?.handled && !this.needsEvents(id)) loaded.runtime.confirm(id, loaded.handled);
  }

  /**
   * The session's machine restarted and took its agent along, as a restart of this server does to every session: it
   * isn't loaded any more, and shows its chat from the log until it is. The log says so, for its resume (./resume.ts).
   */
  private unloadLost(s: ManagedSession, live: LiveSession) {
    const { id } = s;
    this.opts.record(id, { type: "server_stopping" });
    s.unload();
    const record = this.opts.registry.get(id);
    if (!record) return;
    live.restart(toSession(record, "idle")).showHistory(this.loggedChat(record));
    s.preview = live;
  }

  /**
   * A host's process died, or the connection to it dropped: every session it hosted is dead until
   * reopened, which starts a new one. Streams already open stay on the dead epoch; a wake (restart)
   * reloads it.
   */
  private onExit(
    agents: HostAgents,
    cli: AgentCliId,
    runtime: Promise<Runtime>,
    { reason, status, lost, events }: AgentExit,
  ) {
    // Only one process per CLI runs on a host at a time, so every one of its sessions there was on this one.
    const of = agents.cli(cli);
    if (of.runtime !== runtime) return;
    of.runtime = undefined;
    of.up = false;
    const { name: host, attached: holder } = agents;
    const crash = { at: new Date(this.now()).toISOString() };
    const crashed: AgentEvent[] = [];
    for (const { s, loaded } of this.allLoaded()) {
      const { id } = s;
      if (loaded.host !== host || loaded.cli !== cli) continue;
      const mark = () => void crashed.push(this.lose(s, loaded, { reason, lost }, crash));
      const event = events?.find((e) => e.session === id);
      if (event && holder) this.handling(holder, event, mark);
      else mark();
      if (!lost) void status.then((exit) => this.addExitStatus(s, crash, exit));
    }
    // Those of sessions that weren't loaded here any more too.
    for (const { session, n } of events ?? []) holder?.confirm(session, n);
    for (const e of crashed) this.emit(e);
  }

  /** A loaded session's agent is gone: it crashed, or was lost with what runs it. Gives the event to emit. */
  private lose(
    s: ManagedSession,
    loaded: Loaded,
    { reason, lost }: { reason: string; lost?: boolean | undefined },
    crash = { at: new Date(this.now()).toISOString() },
  ): AgentEvent {
    if (!lost) return this.markCrashed(s, loaded, reason, crash);
    this.unloadLost(s, loaded.live);
    return { type: "cut_off", id: s.id };
  }

  /** One session's own process died, while the one that hosts it goes on with the others. */
  private async crash(s: ManagedSession, loaded: Loaded, reason: string) {
    // First what the adapter may still hold of it, or a wake could be given that.
    await loaded.runtime.closeSession(s.id).catch(() => undefined);
    // It was closed meanwhile, or crashed with the adapter.
    if (s.loaded !== loaded) return;
    this.emit(this.markCrashed(s, loaded, reason, { at: new Date(this.now()).toISOString() }));
  }

  /** Makes a loaded session dead, until it's reopened; gives the event to emit. */
  private markCrashed(s: ManagedSession, { live }: Loaded, reason: string, crash: { at: string }): AgentEvent {
    const { id } = s;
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
    s.unload();
    s.dead = { error: reason, crash };
    return { type: "crashed", id, reason, running };
  }

  /**
   * Adds how the process exited to a session's crash, if it's still dead from that crash. Only the
   * session as listed gets it: its stream's epoch ended with the crash.
   */
  private addExitStatus(s: ManagedSession, crash: { at: string }, exit: ExitStatus) {
    if (s.dead?.crash === crash) s.dead = { ...s.dead, crash: { ...crash, ...exit } };
  }
}

/** Settles once: the server goes on with what the one before it left. */
class Going {
  go: () => void = () => undefined;
  readonly gone = new Promise<void>((resolve) => {
    this.go = resolve;
  });
}

type NewRecord = {
  cwd: string;
  title: string;
  role: SessionRecord["role"];
  spaceId: string | undefined;
  host: string;
  cli: AgentCliId;
  handover: string | undefined;
  earlier?: string[] | undefined;
};

/** A turn that failed because the agent CLI's login expired, to run again after a login. */
type LoginRetry = NonNullable<NonNullable<SessionRecord["loginWait"]>["retry"]>;
const textOf = (prompt: acp.ContentBlock[]) =>
  prompt.map((b) => (b.type === "text" && !b.text.startsWith(CONTEXT_MARK) ? b.text : "")).join("");

const contextBlock = (text: string): acp.ContentBlock => ({ type: "text", text: `${CONTEXT_MARK}${text}` });

/** What goes with a message said in conversation mode (task 456). */
const CONVERSATION_NOTE =
  "The user said this in conversation mode: they're talking with you by voice. Always respond to them right away " +
  "instead of doing the work and then responding. It needs to feel conversational, so work should happen elsewhere.";

const ON_HOLD_NOTE =
  "Meatspace is on hold: nothing in it starts by itself, and the user is looking around. Do only what they ask now, " +
  "and don't go on with earlier work unless they ask. What you send to other spaces, workers you start too, waits until the hold is over.";

const heldSinceNote = (since: string) =>
  `The turn you go on with is from before Meatspace was put on hold (${since}). What it was doing may have been done since, ` +
  "here or on another machine: check that before you do anything that can't be undone or shouldn't happen twice.";

const conversationBlocks = (conversation: boolean) => (conversation ? [contextBlock(CONVERSATION_NOTE)] : []);

const cliOf = (record: { cli?: AgentCliId | undefined }): AgentCliId => record.cli ?? "claude";

const isCompacted = (update: { sessionUpdate: string; status?: unknown }) =>
  update.sessionUpdate === "compaction_update" && update.status === "completed";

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
    held: _____,
    guard: ______,
    modeBefore: _______,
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
