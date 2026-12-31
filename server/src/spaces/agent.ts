import {
  AGENT_CLIS,
  type AgentCliId,
  type AgentSession,
  type Attachment,
  type AttachRequest,
  type BriefingText,
  DEFAULT_AGENT_CLI,
  type DeliveredEntry,
  type InboxEntry,
  type PendingBriefing,
  type SessionWork,
  type SpaceInboxEntry,
  type SpaceStatus,
  type WorkflowAgent,
} from "@meatspace/shared";
import { z } from "zod";
import { type AgentManager, ConflictError, isSessionGone, LoginRequiredError, NotFoundError } from "../agents/manager";
import { callerMode } from "../agents/modes";
import { hostOf, isRemote, meatspaceHost, originOf, RateLimit } from "../agents/off-machine";
import { type Chain, ChainError } from "../chain/chain";
import { JobFile } from "../job-file";
import type { Delivered } from "../machines/sites";
import type { SiteMessage } from "../machines/sites-api";
import type { SpaceStore } from "./store";
import type { SpaceUpdates } from "./updates";

/** The model value an agent CLI offers for its own default (Claude Code's "Default (recommended)"). */
const CLI_MODEL = "default";

/** An agent's message that starts another space's agent, from when the space's preamble is taken until it's in the inbox. */
export const FirstMessage = z.object({
  id: z.string(),
  spaceId: z.string(),
  from: z.string(),
  /** The sender's machine, if that's another: it may be gone when this is sent after a stop. */
  fromHost: z.string().optional(),
  text: z.string(),
  preamble: z.string().optional(),
  request: z.string().optional(),
  at: z.iso.datetime().optional(),
});
export type FirstMessage = z.infer<typeof FirstMessage>;

/** A session whose agent asked to be restarted once its turn ends. */
export const RestartAsked = z.object({ id: z.string() });
export type RestartAsked = z.infer<typeof RestartAsked>;

/** A space whose agent can't start as its settings say, e.g. an agent CLI Meatspace doesn't run. */
export class SpaceAgentError extends Error {}

export type SpaceAgentsOptions = {
  spaces: SpaceStore;
  agents: AgentManager;
  chain: Chain;
  updates: SpaceUpdates;
  /** The first messages on their way; left out by tests that don't use it. */
  firstMessages?: JobFile<FirstMessage>;
  /** The restarts agents asked for; left out by tests that don't restart the server. */
  restarts?: JobFile<RestartAsked>;
  /** The space's working folder on its host, made first if it needs one. */
  folderOf: (spaceId: string) => string | Promise<string>;
  /** Where the files attached to the space's messages are saved on its host (see SpaceFolders.attachmentsDir). */
  attachmentsDir: (spaceId: string) => Promise<string>;
  /** The space's summary as last written, to start a conversation on another agent CLI with. */
  summary?: (spaceId: string) => string | undefined;
  /** What the briefing on top of the agent's next prompt would cover (see Subscriptions); none if left out. */
  pendingBriefing?: (sessionId: string) => PendingBriefing | undefined;
  /** The workflow runs and subagents of a session on this machine, from its transcripts; none if left out. */
  sessionWork?: (sessionId: string) => SessionWork;
  /** The finished agents of one of a session's workflow runs. */
  finishedAgents?: (sessionId: string, runId: string) => WorkflowAgent[];
};

const isAgentCli = (id: string): id is AgentCliId => Object.hasOwn(AGENT_CLIS, id);

type PromptOptions = {
  skipBriefing?: boolean;
  steer?: boolean;
  fast?: boolean;
  conversation?: boolean;
  /** The machine its agent has to be on. */
  onlyOn?: string;
  /** The agent that sent it, if the user didn't. */
  by?: string | undefined;
};

/** Fails unless the space's agent is on `host`: it stays where it started when the space moves. */
function mustBeOn(host: string, agent: AgentSession) {
  const on = hostOf(agent);
  if (on !== host)
    throw new ConflictError(`this space's agent is still on ${on}, not on ${host}: start a new conversation first`);
}

/**
 * Each space's one agent session. Prompting a space that has none starts it from the space's
 * settings (folder, host, role, agent CLI, permission mode, model); a prompt sent while it works
 * waits in its inbox, and one sent while it sleeps wakes it.
 */
export class SpaceAgents {
  /** Agents being started, by space, so two prompts at once start one. */
  private readonly starting = new Map<string, Promise<AgentSession>>();
  /** How many of the user's messages each space is taking now (starting or waking its agent first). */
  private readonly taking = new Map<string, number>();

  private readonly restarts: JobFile<RestartAsked>;
  /** Those being restarted because they asked for it. */
  private readonly restarting = new Set<string>();

  private readonly fromSites = new RateLimit();

  constructor(private readonly opts: SpaceAgentsOptions) {
    this.restarts = opts.restarts ?? new JobFile(undefined, RestartAsked);
    // A session whose transcript was never written (a restart came before its first turn) can't ever be loaded: its
    // space gets a new conversation, which takes over the inbox (the brief and preamble among it), without waiting for a restart.
    opts.agents.on((e) => {
      if (e.type === "turn_end" && this.restarts.has(e.id)) return this.restartAsAsked(e.id);
      if (e.type === "cut_off") return this.restarts.remove(e.id);
      if (e.type === "login_restored_unstarted") return void this.startAfterLogin(e.id);
      // Its turn may have ended as the server before this one did.
      if (e.type === "went_on" && this.restarts.has(e.id) && opts.agents.get(e.id)?.state === "idle")
        return this.restartAsAsked(e.id);
      if (e.type !== "lost" && (e.type !== "crashed" || !e.gone)) return;
      const spaceId = opts.agents.get(e.id)?.spaceId;
      if (spaceId) void this.recoverGone(spaceId, e.id);
    });
  }

  /**
   * As the server starts: agents that asked for a restart got one if they ended with the server before it. The others
   * (`left`) get theirs once it's known whether they went on.
   */
  goOn(left: ReadonlySet<string>) {
    for (const { id } of this.restarts.cutOff) if (!left.has(id)) this.restarts.remove(id);
  }

  private restartAsAsked(id: string) {
    const spaceId = this.opts.agents.get(id)?.spaceId;
    if (!spaceId) return this.restarts.remove(id);
    if (this.restarting.has(id)) return;
    this.restarting.add(id);
    void this.restartAtRequest(spaceId, id).finally(() => this.restarting.delete(id));
  }

  /** Restarts the agent, then tells it so: it asked for this (see requestRestart). */
  private async restartAtRequest(spaceId: string, id: string) {
    try {
      try {
        await this.restart(spaceId);
      } catch (e) {
        // A queued message started the next turn first: the restart stays pending for that turn's end.
        if (!(e instanceof ConflictError)) this.restarts.remove(id);
        throw e;
      }
      this.restarts.remove(id);
      await this.prompt(spaceId, "Meatspace restarted you at your request, as your turn ended. Carry on.", {
        skipBriefing: true,
        by: id,
      });
    } catch (e) {
      console.error(`restart of ${spaceId} at its agent's request:`, e);
    }
  }

  /** Has the space's agent restarted (same conversation) once its current turn ends: for an agent restarting itself. */
  requestRestart(spaceId: string) {
    this.restarts.put({ id: this.mustOf(spaceId).id });
  }

  private async recoverGone(spaceId: string, id: string) {
    try {
      if (this.of(spaceId)?.id === id && !this.starting.has(spaceId)) await this.recover(spaceId);
    } catch (e) {
      console.error(`new conversation for ${spaceId} (session ${id} has no transcript):`, e);
    }
  }

  /** A new conversation in place of one that can't be loaded, or the one that's starting already. */
  private recover(spaceId: string): Promise<AgentSession> {
    return this.starting.get(spaceId) ?? this.newConversation(spaceId, undefined, undefined, true);
  }

  /** Replaces the session that never started for want of a login; what waits for it goes to the new one. */
  private async startAfterLogin(id: string) {
    const spaceId = this.opts.agents.get(id)?.spaceId;
    if (!spaceId || this.of(spaceId)?.id !== id || this.starting.has(spaceId)) return;
    try {
      await this.newConversation(spaceId);
    } catch (e) {
      console.error(`starting the agent of ${spaceId} after a login:`, e);
    }
  }

  /** The space's agent, if it has one; SpaceNotFoundError if there's no such space. */
  of(spaceId: string): AgentSession | undefined {
    this.opts.spaces.get(spaceId);
    return this.opts.agents.ofSpace(spaceId);
  }

  /** Whether agent session `caller` may start the space's agent: not when the space's permission mode isn't its own. */
  mayStart(spaceId: string, caller: string): boolean {
    const { spaces, agents } = this.opts;
    return !!this.of(spaceId) || spaces.get(spaceId).settings.permissionMode === callerMode(agents.get(caller), spaces);
  }

  /** The space's agent; NotFoundError if it has none yet. */
  mustOf(spaceId: string): AgentSession {
    const session = this.of(spaceId);
    if (!session) throw new NotFoundError(`space ${spaceId} has no agent yet`);
    return session;
  }

  /**
   * The space's state, from its agent (see SpaceState), whether it has an agent and new updates,
   * what it waits on while blocked (a request, or a login), and its host if that's offline.
   */
  stateOf(spaceId: string): SpaceStatus {
    const host = hostOf(this.opts.spaces.get(spaceId).settings);
    const agent = this.of(spaceId);
    const state = this.agentState(spaceId);
    const subagents = agent?.backgroundWork?.filter((t) => t.type === "subagent").length;
    return {
      ...state,
      ...(agent ? { agentId: agent.id } : {}),
      ...(state.state === "blocked" && agent?.waiting
        ? { waiting: agent.waiting.request, waitingSince: agent.waiting.since }
        : {}),
      ...(agent?.loginRequired && { loginRequired: true }),
      ...(state.state === "idle" && agent?.background ? { backgroundTasks: agent.background } : {}),
      ...(state.state === "idle" && subagents ? { backgroundSubagents: subagents } : {}),
      newUpdates: this.opts.updates.has(spaceId),
      ...(this.opts.agents.offline(host) && !this.opts.agents.settingUp?.(host) ? { offlineHost: host } : {}),
      ...(this.opts.agents.asleep(host) ? { asleepHost: host } : {}),
    };
  }

  /** The user has opened the space: its new updates are reviewed. */
  seen(spaceId: string) {
    this.opts.updates.seen(spaceId);
  }

  private agentState(spaceId: string): Pick<SpaceStatus, "state" | "crash"> {
    const agent = this.of(spaceId);
    if (agent && this.opts.agents.restarting(agent.id)) return { state: "restarting" };
    if (agent?.state === "dead") return { state: "crashed", ...(agent.crash ? { crash: agent.crash } : {}) };
    if (agent?.waiting || agent?.loginRequired) return { state: "blocked" };
    if (agent?.state === "running" || this.taking.has(spaceId) || (agent && this.opts.chain.isDelivering(agent.id)))
      return { state: "working" };
    return { state: "idle" };
  }

  /**
   * Sends the user's message (or that of the agent `by`, sent as the App does) to the space's agent, starting it first if there's none; the inbox
   * entry if it waits. A crashed agent is refused here rather than queued: it takes nothing until it's restarted.
   */
  async prompt(
    spaceId: string,
    text: string,
    { skipBriefing = false, steer = false, fast = false, conversation = false, onlyOn, by }: PromptOptions = {},
  ): Promise<InboxEntry | undefined> {
    if (this.of(spaceId)?.state === "dead") throw new ConflictError("the agent crashed: restart it first");
    this.taking.set(spaceId, (this.taking.get(spaceId) ?? 0) + 1);
    const preamble = this.takePreamble(spaceId);
    try {
      const session = await this.start(spaceId);
      if (onlyOn !== undefined) mustBeOn(onlyOn, session);
      const send = (to: string) =>
        this.opts.chain.fromUser(to, preamble ? `${preamble}\n\n${text}` : text, {
          queue: true,
          skipBriefing,
          steer,
          fast,
          conversation,
          wrote: text,
          by,
        });
      // An agent with no transcript to load is replaced by a new conversation (see the constructor): the message goes there.
      return await send(session.id).catch(async (e) => {
        if (!isSessionGone(e)) throw e;
        return send((await this.recover(spaceId)).id);
      });
    } catch (e) {
      if (preamble) this.opts.spaces.change(spaceId, { settings: { preamble } });
      // Deleted meanwhile, which ended its agent.
      this.opts.spaces.get(spaceId);
      throw e;
    } finally {
      const left = (this.taking.get(spaceId) ?? 1) - 1;
      if (left) this.taking.set(spaceId, left);
      else this.taking.delete(spaceId);
    }
  }

  /** What a handler of a Site on this machine tells its space's agent, as the user's own message: they clicked. */
  async promptFromSite(spaceId: string, text: string) {
    return this.prompt(spaceId, text, { onlyOn: meatspaceHost() });
  }

  /**
   * What a handler of a Site here tells its space's agent when a linked Meatspace's user has it open: what they click is
   * what they say, kept as from there (`at`), as what they write in the chat is.
   */
  async promptFromLinkedSite(spaceId: string, text: string, at: string) {
    const entry = { from: null, kind: "user", text, wrote: text, fromHost: at, origin: { by: "user", at } } as const;
    return this.post(spaceId, entry, (agent) => mustBeOn(meatspaceHost(), agent));
  }

  /**
   * What a handler of a Site on `host` tells its space's agent. It's that machine's word, not the user's, so it goes in
   * the inbox, reaches only an agent there, and only so often. One that came before isn't delivered again; one for a
   * space that isn't there any more is dropped.
   */
  async messageFromSite(host: string, { id, space, text }: SiteMessage): Promise<Delivered> {
    if (this.opts.chain.hasFrom(host, id)) return "taken";
    const { spaces } = this.opts;
    if (!spaces.has(space) || hostOf(spaces.get(space).settings) !== host) return "dropped";
    try {
      if (!this.fromSites.allow(host)) throw new ConflictError(`the Sites on ${host} have sent too many messages`);
      const entry = { from: null, kind: "site", fromHost: host, idThere: id, text } as const;
      await this.post(space, entry, (agent) => mustBeOn(host, agent));
      return "taken";
    } catch (e) {
      console.error(`a message from the Site of ${space} on ${host} waits:`, (e as Error).message);
      return "later";
    }
  }

  /** A message from the script `sender` to the space's agent's inbox, like an agent's message_agent (see post). */
  messageFromScript(spaceId: string, sender: string, text: string): Promise<InboxEntry> {
    return this.post(spaceId, { from: null, kind: "script", sender, text });
  }

  /**
   * Puts an entry in the space's agent's inbox: delivered between its turns, starting its agent in the space's own
   * saved settings if there's none, unless `check` throws. The entry. An agent's with an `id` isn't lost to a stop
   * while the agent starts (see sendCutOff).
   */
  async post(
    spaceId: string,
    entry: Omit<Parameters<Chain["send"]>[0], "to">,
    check: (agent: AgentSession) => void = () => undefined,
  ): Promise<InboxEntry> {
    this.opts.spaces.get(spaceId);
    const { id, from, text, request } = entry;
    // Before an agent is started for it.
    const no = this.opts.spaces.held(spaceId) || this.opts.chain.notSend(entry, { id: this.of(spaceId)?.id, spaceId });
    if (no) throw new ChainError(no);
    const { firstMessages } = this.opts;
    const preamble = this.takePreamble(spaceId, (preamble) => {
      if (!id || !from) return;
      const sender = this.opts.agents.get(from);
      const fromHost = originOf(sender);
      firstMessages?.put({ id, spaceId, from, fromHost, text, request, preamble, at: new Date().toISOString() });
    });
    try {
      const session = await this.start(spaceId);
      check(session);
      return this.opts.chain.send({ ...entry, to: session.id, text: preamble ? `${preamble}\n\n${text}` : text });
    } catch (e) {
      if (preamble) this.opts.spaces.change(spaceId, { settings: { preamble } });
      throw e;
    } finally {
      if (id) firstMessages?.remove(id);
    }
  }

  /**
   * Finishes the first messages the last stop cut off: one whose space got its agent goes to it. For another, nobody
   * was told it was sent: only the space's preamble comes back. `heldSince`: when a hold since that stop began, if one did.
   */
  sendCutOff(heldSince?: string) {
    for (const { id, spaceId, preamble, at = heldSince, ...entry } of this.opts.firstMessages?.cutOff ?? []) {
      try {
        if (this.opts.spaces.has(spaceId)) {
          const agent = this.of(spaceId);
          const text = preamble ? `${preamble}\n\n${entry.text}` : entry.text;
          // Its machine's setting may have been changed since.
          const refused = !!this.opts.chain.notSend({ ...entry, kind: "message" }, { id: agent?.id, spaceId });
          if (!refused && agent && !this.opts.chain.sent(id, entry.from, entry.text))
            this.opts.chain.send({
              ...entry,
              request: entry.request,
              id,
              createdAt: at,
              to: agent.id,
              kind: "message",
              text,
            });
          else if ((refused || !agent) && preamble && !this.opts.spaces.get(spaceId).settings.preamble)
            this.opts.spaces.change(spaceId, { settings: { preamble } });
        }
        this.opts.firstMessages?.remove(id);
      } catch (e) {
        console.error(`the first message to ${spaceId}, cut off by the last stop:`, e);
      }
    }
  }

  /**
   * The space's preamble, cleared, if this prompt is the one starting its agent; later prompts, restarts and new
   * conversations get none. `keep` saves it with what it goes on top of before it's cleared.
   */
  private takePreamble(spaceId: string, keep?: (preamble: string | undefined) => void): string | undefined {
    const { preamble } = this.opts.spaces.get(spaceId).settings;
    const first = !!preamble && !this.of(spaceId) && !this.starting.has(spaceId);
    keep?.(first ? preamble : undefined);
    if (!first) return undefined;
    this.opts.spaces.change(spaceId, { settings: { preamble: null } });
    return preamble;
  }

  /**
   * What the space's agent delegated in-session (workflows, subagents), from its transcripts. Another machine's client
   * reads those there; with none, or while it's away, it says so instead.
   */
  async sessionWork(spaceId: string): Promise<SessionWork> {
    const agent = this.of(spaceId);
    if (!agent) return { workflows: [], subagents: [] };
    if (!isRemote(agent)) return this.opts.sessionWork?.(agent.id) ?? { workflows: [], subagents: [] };
    const { agents } = this.opts;
    try {
      return await agents.recordsOn(hostOf(agent)).sessionWork(agent.id);
    } catch (e) {
      return {
        workflows: [],
        subagents: [],
        unavailable: `Can't see what runs in the background: ${(e as Error).message}.`,
      };
    }
  }

  /** The finished agents of one of those workflow runs, which the list above only counts. */
  async finishedAgents(spaceId: string, runId: string): Promise<WorkflowAgent[]> {
    const agent = this.of(spaceId);
    if (!agent) return [];
    if (isRemote(agent)) return this.opts.agents.recordsOn(hostOf(agent)).finishedAgents(agent.id, runId);
    return this.opts.finishedAgents?.(agent.id, runId) ?? [];
  }

  /** What the briefing on top of your next message to the space would cover; undefined if none would go. */
  pendingBriefing(spaceId: string): PendingBriefing | undefined {
    const agent = this.of(spaceId);
    return agent && this.opts.pendingBriefing?.(agent.id);
  }

  /** The text of the briefing your next message to the space would carry, written now if need be; nothing is sent. */
  async briefingText(spaceId: string): Promise<BriefingText> {
    const briefing = await this.opts.agents.nextBriefing(this.mustOf(spaceId).id);
    if (!briefing) throw new SpaceAgentError("Couldn't write the briefing");
    return { text: briefing.text ?? null };
  }

  /**
   * What waits for the space's agent, oldest first; nothing while it has none. Not a briefing: it waits for the
   * next prompt (the briefing chip shows it), and listed under an idle chat it looks like a stuck message.
   */
  queueOf(spaceId: string): SpaceInboxEntry[] {
    const agent = this.of(spaceId);
    if (!agent) return [];
    const error = this.opts.chain.failureOf(agent.id);
    return this.opts.chain
      .waiting(agent.id)
      .filter((e) => e.kind !== "briefing")
      .map((e, i) => ({
        ...this.chatEntry(e),
        ...(error && !i && { error }),
        ...(this.opts.chain.isHeld(agent.id, e) && { held: true }),
      }));
  }

  /** What was delivered to the space's agent from others, oldest first; nothing while it has none. */
  deliveredOf(spaceId: string): DeliveredEntry[] {
    const agent = this.of(spaceId);
    if (!agent) return [];
    return this.opts.chain
      .delivered(agent.id)
      .filter((e) => e.kind !== "user")
      .map((e) => {
        const { text: _, ...entry } = this.chatEntry(e);
        return entry;
      });
  }

  private chatEntry({ id, kind, text, taskName, sender, from, about }: InboxEntry): SpaceInboxEntry {
    const source = from ?? about;
    const fromSpace = source && this.opts.agents.get(source)?.spaceId;
    return {
      id,
      kind,
      text,
      ...(taskName && { taskName }),
      ...(sender && { sender }),
      ...(fromSpace && { fromSpace }),
    };
  }

  /**
   * Calls `listener` with the space's queue and what was delivered to its agent, now and whenever
   * either changes; returns the function that stops it.
   */
  watchInbox(
    spaceId: string,
    listener: (
      event: { type: "queue"; entries: SpaceInboxEntry[] } | { type: "delivered"; entries: DeliveredEntry[] },
    ) => void,
  ): () => void {
    const told = { queue: "", delivered: "" };
    const tell = () => {
      // Deleted meanwhile: its stream is ending. This runs inside every inbox write, so it must not throw.
      if (!this.opts.spaces.has(spaceId)) return;
      const queue = this.queueOf(spaceId);
      const delivered = this.deliveredOf(spaceId);
      const json = { queue: JSON.stringify(queue), delivered: JSON.stringify(delivered) };
      if (json.queue !== told.queue) listener({ type: "queue", entries: queue });
      if (json.delivered !== told.delivered) listener({ type: "delivered", entries: delivered });
      Object.assign(told, json);
    };
    tell();
    return this.opts.chain.onInboxChange(tell);
  }

  /** Replaces the text of a message still waiting for the space's agent. */
  editQueued(spaceId: string, entryId: string, text: string) {
    this.opts.chain.editWaiting(this.mustOf(spaceId).id, entryId, text);
  }

  /** Delivers a message still waiting for the space's agent into the turn that's running now (steering). */
  sendNow(spaceId: string, entryId: string, byUser: boolean) {
    return this.opts.chain.sendNow(this.mustOf(spaceId).id, entryId, byUser);
  }

  /** Moves a message still waiting for the space's agent one place earlier or later. */
  moveQueued(spaceId: string, entryId: string, direction: "up" | "down") {
    this.opts.chain.moveWaiting(this.mustOf(spaceId).id, entryId, direction);
  }

  /** Takes a message still waiting for the space's agent back out. */
  cancelQueued(spaceId: string, entryId: string) {
    this.opts.chain.cancelWaiting(this.mustOf(spaceId).id, entryId);
  }

  /**
   * Stops the agents of these spaces (ones being deleted): each is ended, so it's no longer listed.
   * One still starting is ended once it has started.
   */
  async end(spaceIds: Set<string>) {
    await Promise.allSettled([...spaceIds].flatMap((id) => this.starting.get(id) ?? []));
    const gone = this.opts.agents.list().filter((s) => s.spaceId !== undefined && spaceIds.has(s.spaceId));
    const ended = await Promise.allSettled(gone.map((s) => this.opts.agents.end(s.id)));
    for (const r of ended) if (r.status === "rejected") console.error("ending a deleted space's agent:", r.reason);
  }

  /**
   * Starts a new conversation: a fresh agent, started from the space's settings, takes
   * over from the space's agent (its inbox, the reports it owes, its subscriptions), which is ended
   * with nothing of it carried over; its transcript stays on disk. Prompts meanwhile go to the new one.
   * `recovering`: the old one couldn't be loaded, so it isn't the user who asked for a clean one.
   */
  newConversation(
    spaceId: string,
    switchTo?: AgentCliId,
    handover?: string,
    recovering = false,
  ): Promise<AgentSession> {
    if (this.starting.has(spaceId)) throw new ConflictError("the space's agent is starting");
    const old = this.mustOf(spaceId);
    const replace = (async () => {
      // One that never started may be switched to a CLI that isn't logged in either.
      const holdForLogin = this.opts.agents.unstarted(old.id) && switchTo !== undefined;
      const fresh = await this.create(spaceId, {
        switchTo,
        handover: handover ?? old.handover,
        holdForLogin,
        ...(recovering && { continues: old.id }),
      });
      await this.opts.agents.end(old.id, { replacedBy: fresh.id });
      return fresh;
    })().finally(() => this.starting.delete(spaceId));
    this.starting.set(spaceId, replace);
    return replace;
  }

  /**
   * Saves a file attached to a message in the space's attachments folder on its host, where the agent
   * can read it.
   */
  async attach(spaceId: string, { name, data }: AttachRequest): Promise<Attachment> {
    const host = hostOf(this.opts.spaces.get(spaceId).settings);
    const agent = this.of(spaceId);
    if (agent) mustBeOn(host, agent);
    return { path: await this.opts.agents.attach(host, spaceId, () => this.opts.attachmentsDir(spaceId), name, data) };
  }

  /**
   * Switches the space's agent, if it has one, to a permission mode or model just set in the
   * space's settings, so it and the conversations after it run as they say. A model unset is the
   * agent CLI's own: its `default`, where it offers one.
   */
  async useSettings(
    spaceId: string,
    change: { agentCli?: string; permissionMode?: string; model?: string | null; effort?: string },
    /** Without the space's summary for the new agent, after a change of agent CLI. */
    { bare = false } = {},
  ) {
    const { agentCli, permissionMode } = change;
    let { model, effort } = change;
    let agent = this.of(spaceId);
    if (!agent) return;
    if (agentCli !== undefined && agentCli !== (agent.cli ?? DEFAULT_AGENT_CLI)) {
      agent = await this.switchCli(spaceId, agent, agentCli, bare);
      // Those were picked from the old CLI's lists.
      model = undefined;
      effort = undefined;
    }
    // One that never started takes the space's settings when it does.
    if (this.opts.agents.unstarted(agent.id)) return;
    // Even to the mode it's in, which may be Ask just for a turn: picked, it stays.
    if (permissionMode !== undefined) await this.opts.agents.setMode(agent.id, permissionMode);
    const to = model === null && agent.model?.options.some((o) => o.value === CLI_MODEL) ? CLI_MODEL : model;
    if (to && agent.model?.current !== to) await this.opts.agents.setModel(agent.id, to);
    // After the model, which decides the levels on offer; a level it doesn't offer is left.
    const after = this.of(spaceId);
    if (effort && after?.effort?.current !== effort && after?.effort?.options.some((o) => o.value === effort))
      await this.opts.agents.setEffort(agent.id, effort);
  }

  /**
   * The composer's mode and model chips: switches the space's agent and keeps the choice as the
   * space's setting, so its settings and its next conversation show what it runs on. The agent CLI's
   * own model is kept as no model set.
   */
  async choose(spaceId: string, choice: { permissionMode?: string; model?: string; effort?: string }) {
    const model = choice.model === CLI_MODEL ? null : choice.model;
    const settings = { ...choice, ...(model !== undefined && { model }) };
    await this.useSettings(spaceId, settings);
    this.opts.spaces.change(spaceId, { settings });
  }

  /** Cancels the agent's running turn. */
  cancel(spaceId: string) {
    return this.opts.agents.cancel(this.mustOf(spaceId).id);
  }

  /**
   * Loads the agent again from its transcript, so it starts with the config as it is now (CLAUDE.md,
   * skills, settings, the space's role) and keeps its chat: a crashed or sleeping one is woken, an idle one put to sleep
   * first. A crashed one shows as restarting meanwhile. One mid-turn, or waiting on an answer, is refused.
   */
  async restart(spaceId: string) {
    const { id, state } = this.mustOf(spaceId);
    if (this.opts.agents.unstarted(id)) return this.newConversation(spaceId);
    if (state !== "dead" && state !== "asleep") await this.opts.agents.sleepNow(id);
    // With the space's role as it is now: edited, or another one picked, since the agent started.
    this.opts.agents.setRole(id, this.opts.spaces.get(spaceId).settings.role);
    // One that never got a transcript (a restart came before its first turn) can't be loaded: a new conversation
    // takes over its inbox instead.
    return this.opts.agents.wake(id).catch((e) => (isSessionGone(e) ? this.recover(spaceId) : Promise.reject(e)));
  }

  /**
   * Histories don't carry over between agent CLIs, so the space gets a new conversation, whose first prompt
   * carries the space's summary. The old one is kept if the new one can't start.
   */
  private async switchCli(spaceId: string, agent: AgentSession, to: string, bare: boolean) {
    if (!isAgentCli(to)) throw new SpaceAgentError(`agent CLI ${to} isn't supported`);
    if (agent.state === "running" || agent.waiting) throw new ConflictError("the agent is busy: stop it first");
    const from = AGENT_CLIS[agent.cli ?? DEFAULT_AGENT_CLI];
    const handover = [
      `This space's agent was switched from ${from} to ${AGENT_CLIS[to]}, which starts a new conversation: the earlier chat doesn't carry over.`,
      ...(bare ? [] : [this.summaryOf(spaceId)]),
    ].join("\n\n");
    const fresh = await this.newConversation(spaceId, to, handover);
    this.opts.spaces.change(spaceId, { settings: { model: null, effort: undefined } });
    return fresh;
  }

  /**
   * The space's agent, started if it has none. One still starting is waited for, as it's already
   * listed before its mode and model are set.
   */
  async start(spaceId: string): Promise<AgentSession> {
    const inProgress = this.starting.get(spaceId);
    const existing = this.of(spaceId);
    if (inProgress) {
      // While one that never started is being replaced, and the login turns out still missing, it goes on holding.
      if (!existing || !this.opts.agents.unstarted(existing.id)) return inProgress;
      return inProgress.catch((e) => {
        if (e instanceof LoginRequiredError) return existing;
        throw e;
      });
    }
    if (existing) return existing;
    const start = this.create(spaceId, { holdForLogin: true }).finally(() => this.starting.delete(spaceId));
    this.starting.set(spaceId, start);
    return start;
  }

  /** Whether the space's agent is being started, or replaced. */
  isStarting(spaceId: string): boolean {
    return this.starting.has(spaceId);
  }

  /**
   * A new agent for a space being moved to another machine, where its conversation can't go. It takes over from the
   * space's agent once that is ended.
   */
  createForMove(spaceId: string, handover: string, continues: string): Promise<AgentSession> {
    return this.create(spaceId, {
      handover: [handover, this.summaryOf(spaceId)].join("\n\n"),
      moving: true,
      continues,
    });
  }

  private summaryOf(spaceId: string): string {
    const summary = this.opts.summary?.(spaceId);
    return summary ? `Summary of the space so far:\n\n${summary}` : "The space has no summary yet.";
  }

  /** Starts an agent for the space from its settings. `moving`, `holdForLogin`: see AgentManager.create. */
  private async create(
    spaceId: string,
    {
      switchTo,
      handover,
      moving = false,
      holdForLogin = false,
      continues,
    }: { switchTo?: AgentCliId; handover?: string; moving?: boolean; holdForLogin?: boolean; continues?: string } = {},
  ): Promise<AgentSession> {
    const settingsNow = this.opts.spaces.get(spaceId).settings;
    // A model and thinking level are one CLI's own names, so a switch takes neither along.
    const { model: _, effort: __, ...portable } = settingsNow;
    const {
      host: _on,
      role,
      agentCli = DEFAULT_AGENT_CLI,
      ...settings
    } = switchTo ? { ...portable, agentCli: switchTo } : settingsNow;
    if (!isAgentCli(agentCli)) throw new SpaceAgentError(`agent CLI ${agentCli} isn't supported`);
    return this.opts.agents.create(await this.opts.folderOf(spaceId), {
      host: hostOf(settingsNow),
      cli: agentCli,
      handover,
      roleId: role,
      mode: settings.permissionMode,
      model: settings.model,
      effort: settings.effort,
      spaceId,
      moving,
      holdForLogin,
      ...(continues && { continues }),
    });
  }
}
