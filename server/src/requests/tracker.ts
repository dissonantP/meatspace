import {
  type ChangeRequest,
  type RequestStatus,
  RequestTitle,
  type TrackerAsk,
  withoutMarkers,
} from "@meatspace/shared";
import type { Once } from "../agents/holder/current-call";
import type { AgentEvent, AgentManager } from "../agents/manager";
import { originOf } from "../agents/off-machine";
import type { InboxStore } from "../chain/inbox";
import { askedIn, replyEnd, withoutCode } from "../chain/question";
import type { MachineLevels } from "../machines/levels";
import { type NeedsYou, TASK_OVER } from "../spaces/needs-you";
import type { SpaceStore } from "../spaces/store";
import { clip, oneLine, RequestStore, type SpaceWork, type StoredRequest } from "./store";

export class RequestNotFoundError extends Error {}
/** Something an agent asked of the tracker that it can't have; the message says why. */
export class RequestRefusedError extends Error {}

/** The most open requests an agent can bring a space to. */
const MAX_OPEN = 30;
/** How long a finished request is still listed for its space's agent. */
const RECENT_MS = 2 * 24 * 3600_000;
/** How much is kept of what was said last about a request. */
const SAID = 600;

/** What a link's user wrote for a space, and the space of an agent that would be given it, if that's another. */
type LinkWritten = { link: string; spaceId: string; output?: { spaceId: string } | undefined };

export type TrackerOptions = {
  dataDir: string;
  spaces: SpaceStore;
  agents: AgentManager;
  inbox: InboxStore;
  /** What a marked space asked the user. */
  needsYou: Pick<NeedsYou, "askOf" | "isJudging">;
  levels: Pick<MachineLevels, "sameSide">;
  /** Why a link's user's words are no longer acted on, if they aren't (see linked/scheduled.ts). */
  linkRefuses?: ((task: LinkWritten) => string | undefined) | undefined;
};

/** How a space stands: the request its agent is on, its last turn, and what it needs the user for, if it's marked. */
export type WorkOf = {
  /** Only while it's open. */
  request?: string | undefined;
  /** The same, also when that's finished. */
  on?: string | undefined;
  /** What started the last turn, for one that's about no open request. */
  title?: string | undefined;
  /** The request it's on was finished in the last turn. */
  finished?: boolean | undefined;
  startedAt?: string | undefined;
  endedAt?: string | undefined;
  /** The user started its last turn. */
  byUser?: boolean | undefined;
  /** When its agent was stopped, by the user or an agent above it, if it had no turn since. */
  stopped?: string | undefined;
  /** Whether it needs the user is still being judged. */
  judging?: boolean | undefined;
  needs?: { request?: string | undefined; ask: TrackerAsk; at?: string | undefined } | undefined;
  /** What the user put aside, of what it waits for them for (see `askKey`). */
  aside: string[];
};

/** Known by its space, kind and time, so what a space asks next is something new. */
export const askKey = (space: string, kind: string, at = "") => `${space}|${kind}|${at}`;
export const spaceOfAsk = (key: string) => key.split("|")[0] as string;

const isId = (text: string) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(text);

/**
 * Keeps the user's requests, and the parts of them that spaces were handed. Agents make and finish them, with the
 * `tracker` tool; the rest is followed here. A space is on one request at a time, or none. What its agent sends carries
 * that request's id, so a turn that starts elsewhere is known to be about it. What the user writes, and a turn an agent
 * starts by itself, goes on with what the space was on.
 */
export class Tracker {
  private readonly store: RequestStore;

  constructor(private readonly opts: TrackerOptions) {
    this.store = new RequestStore(opts.dataDir);
    this.moveBlocks();
    opts.agents.on((e) => this.heard(e));
    opts.spaces.onDelete((ids) => this.spacesDeleted(ids));
  }

  /** Blocks as they were kept beside a mark, which counted only while the space had it. */
  private moveBlocks() {
    for (const [spaceId, work] of Object.entries(this.store.data.spaces)) {
      const { needs } = work;
      if (!needs) continue;
      work.needs = undefined;
      const request = this.open(needs.request);
      if (!request || !this.isMarked(spaceId)) continue;
      request.blocked = { what: needs.what, at: needs.at, space: spaceId };
      // What the user put aside stays so under its new key.
      const before = askKey(spaceId, "asked", this.opts.needsYou.askOf(spaceId).at ?? needs.at);
      const after = askKey(spaceId, "asked", `${needs.at} ${request.id}`);
      work.aside = work.aside?.map((key) => (key === before ? after : key));
    }
    this.store.save();
  }

  get requests(): readonly StoredRequest[] {
    return this.store.data.requests;
  }

  /**
   * Why a request a link's user added or reworded isn't acted on for them just now: then no agent is started on it and
   * none is given its title, until that's undone or it's reworded here. `reader`: the space of an agent that would be
   * given it, which the link has to show too.
   */
  lapsed({ link, home }: Pick<StoredRequest, "link" | "home">, reader?: string): string | undefined {
    if (link === undefined) return undefined;
    return this.opts.linkRefuses?.({ link, spaceId: home, ...(reader && { output: { spaceId: reader } }) });
  }

  /** The request itself and those it's a part of, from itself up. */
  upFrom(id?: string): StoredRequest[] {
    return this.store.upFrom(id);
  }

  /** The request an agent is on, also if it has just finished it: what it sends is about that. */
  requestOf(sessionId: string): string | undefined {
    const spaceId = this.opts.agents.get(sessionId)?.spaceId;
    return this.store.request(spaceId && this.store.data.spaces[spaceId]?.request)?.id;
  }

  /** The request a message about request `about` puts a space on: its own part of it, if it has one. */
  landing(spaceId: string, about?: string): string | undefined {
    const current = this.open(this.store.data.spaces[spaceId]?.request);
    if (current && about && this.store.isWithin(current.id, about)) return current.id;
    const up = this.store.upFrom(about);
    const open = up.filter((r) => !r.doneAt);
    return (open.find((r) => r === current || r.home === spaceId) ?? open[0] ?? up[0])?.id;
  }

  workOf(spaceId: string): WorkOf {
    const { request, title, startedAt, endedAt, byUser, stopped, aside = [] } = this.store.data.spaces[spaceId] ?? {};
    const doneAt = this.store.request(request)?.doneAt;
    return {
      request: this.open(request)?.id,
      on: request,
      title,
      finished: !!doneAt && doneAt >= (startedAt ?? ""),
      startedAt,
      endedAt,
      byUser,
      stopped,
      judging: this.opts.needsYou.isJudging(spaceId),
      needs: this.isMarked(spaceId) ? this.needsOf(spaceId) : undefined,
      aside,
    };
  }

  private needsOf(spaceId: string): WorkOf["needs"] {
    const { request } = this.store.data.spaces[spaceId] ?? {};
    const said = this.opts.needsYou.askOf(spaceId);
    // Without a reply to go by, it's what it blocked last.
    const last = this.blockedIn(spaceId).sort((a, b) => a.at.localeCompare(b.at));
    const fallback = said.byHand ? request : (last.at(-1)?.id ?? request);
    const about = this.open((said.about ?? { request: fallback }).request);
    // What it said it needs for that is shorter and plainer than the end of its reply, unless it asked since.
    const blocked = about?.blocked?.space === spaceId ? about.blocked : undefined;
    const named = !said.byHand && blocked && blocked.at >= (said.at ?? "") ? blocked : undefined;
    const text = named?.what ?? said.text;
    return {
      request: about?.id,
      ask: {
        kind: said.byHand && !named ? "marked" : "asked",
        ...(text && { text }),
      },
      // Not known for one marked before this was kept; a time that changed would make it a new ask.
      at: named?.at ?? said.at,
    };
  }

  /** The open requests the space's agent said it needs the user for. */
  blockedIn(spaceId: string) {
    return this.requests.flatMap((r) =>
      !r.doneAt && r.blocked?.space === spaceId ? [{ id: r.id, ...r.blocked }] : [],
    );
  }

  /** When the space's last turn began. */
  turnBegan(spaceId: string): string | undefined {
    return this.store.data.spaces[spaceId]?.startedAt;
  }

  /** What a request was blocked on is over. */
  unblock(id: string) {
    const request = this.store.request(id);
    if (!request?.blocked) return;
    request.blocked = undefined;
    this.store.save();
  }

  /** The user puts these things their spaces wait for aside, or takes them back; `now`: all that each space waits for. */
  putAside(asks: string[], aside: boolean, now: Map<string, string[]>) {
    for (const [spaceId, current] of now) {
      const chosen = current.filter((a) => asks.includes(a));
      if (!chosen.length) continue;
      const work = this.store.space(spaceId);
      const kept = current.filter((a) => work.aside?.includes(a) && !chosen.includes(a));
      work.aside = aside ? [...kept, ...chosen] : kept;
    }
    this.store.save();
  }

  // Requests.

  /** Those a space's agent keeps, open or finished lately: its space's, those under them, and the one it's on. */
  of(spaceId: string): StoredRequest[] {
    const since = new Date(Date.now() - RECENT_MS).toISOString();
    return this.requests.filter((r) =>
      r.doneAt ? r.home === spaceId && r.doneAt > since : this.mayUse(spaceId, r.id),
    );
  }

  /** Whether a request is the space's to finish, remove or move: it belongs there, or is a part of one that does. */
  isOwn(spaceId: string, id: string): boolean {
    return this.store.upFrom(id).some((r) => r.home === spaceId);
  }

  /** Whether the space's agent can go on with a request, or hand it over. */
  mayUse(spaceId: string, id: string): boolean {
    return this.isOwn(spaceId, id) || this.store.data.spaces[spaceId]?.request === id;
  }

  /** Whether the space has as many open requests as an agent can bring it to. */
  isFull(spaceId: string): boolean {
    return this.requests.filter((r) => r.home === spaceId && !r.doneAt).length >= MAX_OPEN;
  }

  /** A new request, which the space's agent, on `host`, is on from now. */
  add(
    spaceId: string,
    title: string,
    { host, parent, link }: { host?: string | undefined; parent?: string | undefined; link?: string | undefined } = {},
  ) {
    if (parent) this.must(parent);
    const request = this.store.add(this.homeOf(spaceId), title, { host, parent, link });
    putOn(this.store.space(spaceId), request.id);
    this.store.save();
    return request;
  }

  /** A new request of the user's, or of a linked one's (`link`), for the space's agent to get to. */
  addByUser(spaceId: string, title: string, link?: string) {
    if (link !== undefined) this.roomOverLink(spaceId);
    const request = this.store.add(this.homeOf(spaceId), title, { byUser: true, wanted: true, link });
    this.edited(request, link);
    this.store.save();
    return request;
  }

  /**
   * What a message of agent `from`'s is about: `task`, a request's id or the title of a new part of what it's on, or
   * else what it's on. It's checked now; the function that's returned makes the new one, in the space the message goes
   * to. `to`: that space, if it's there already.
   */
  handOver(from: string, task?: string, to?: string): (to: string) => string | undefined {
    const session = this.opts.agents.get(from);
    const current = this.requestOf(from);
    if (task === undefined) return () => current;
    if (this.store.request(task) || isId(task)) {
      if (!session?.spaceId || !this.store.request(task) || !this.mayUse(session.spaceId, task))
        throw new RequestRefusedError("no such task of yours: the tracker tool lists them");
      return () => task;
    }
    const title = RequestTitle.safeParse(task);
    if (!title.success) throw new RequestRefusedError("a task's title is 1 to 500 characters");
    if (to && this.isFull(to)) throw new RequestRefusedError("that space has too many open tasks already");
    const parent = this.store.upFrom(current).find((r) => !r.doneAt)?.id;
    return (space) => {
      // The same part handed over again, as when a message failed or its call came again, isn't another one.
      const there = this.requests.find(
        (r) => r.home === space && !r.doneAt && r.parent === parent && r.title === oneLine(title.data),
      );
      if (there) return there.id;
      const made = this.store.add(this.homeOf(space), title.data, { parent, host: originOf(session) });
      this.store.save();
      return made.id;
    };
  }

  /**
   * A part of the task agent `from` is on, or of nothing if it's on none and names one (`task`), that's handed to the
   * Meatspace at the other end of `link`. It's kept in `from`'s space; undefined with no task to speak of.
   */
  handToLink(from: string, link: string, task?: string): { id: string; title: string } | undefined {
    const session = this.opts.agents.get(from);
    if (!session?.spaceId) return undefined;
    const current = this.store.upFrom(this.requestOf(from)).find((r) => !r.doneAt);
    const named = task === undefined ? undefined : this.store.request(task);
    if (task !== undefined && (named ? !this.mayUse(session.spaceId, named.id) : isId(task)))
      throw new RequestRefusedError("no such task of yours: the tracker tool lists them");
    const title = named?.title ?? task ?? current?.title;
    if (title === undefined) return undefined;
    if (!RequestTitle.safeParse(title).success) throw new RequestRefusedError("a task's title is 1 to 500 characters");
    const parent = named?.id ?? current?.id;
    const made = this.store.add(this.homeOf(session.spaceId), title, {
      parent,
      host: originOf(session),
      handed: { link },
    });
    this.store.save();
    return { id: made.id, title: made.title };
  }

  /** How a handed part stands where it was handed, as heard from there: finished there is finished here. */
  heardOfPart(id: string, status: RequestStatus | "gone" | "never") {
    const request = this.store.request(id);
    if (!request?.handed || request.doneAt) return;
    // It never started there, so there's no part.
    if (status === "never") return this.remove(id, request.home);
    // Deleted there with the part unfinished: closed as one whose space is deleted here.
    if (status === "gone") {
      this.store.close(request, new Date().toISOString(), "space_deleted");
      return this.store.save();
    }
    if (status === "done") return this.finish(id, request.home);
    if (request.handed.status === status) return;
    request.handed.status = status;
    this.store.save();
  }

  /** The space's agent goes on with a request, finished or not. */
  resume(spaceId: string, id: string) {
    const request = this.must(id);
    // It goes on, so it doesn't wait for the user any more, unless they marked that space themselves.
    const waited = request.blocked?.space;
    if (
      waited &&
      this.opts.spaces.has(waited) &&
      !this.opts.needsYou.askOf(waited).byHand &&
      this.workOf(waited).needs?.request === id
    )
      this.opts.spaces.change(waited, { settings: { needsYou: false } }, TASK_OVER);
    if (request.doneAt) this.store.reopen(request);
    request.stopped = undefined;
    request.waits = undefined;
    request.blocked = undefined;
    putOn(this.store.space(spaceId), id);
    this.store.save();
  }

  /**
   * The space's agent needs the user for a request. That marks nothing: whether they're needed is up to the reply they
   * get (see NeedsYou), which `by`'s turn shows even if flagged as not worth it.
   */
  block(spaceId: string, id: string, what: string, by: string) {
    const request = this.must(id);
    // It waits for the user now, not for another task whose end would start it again.
    request.waits = undefined;
    request.blocked = {
      what: oneLine(withoutCode(what)) || oneLine(what),
      at: new Date().toISOString(),
      space: spaceId,
    };
    this.opts.agents.asksUser(by);
    this.store.save();
  }

  /** It goes on once request `other`, which may be another space's, is done. */
  wait(id: string, other: string) {
    const request = this.must(id);
    const target = this.must(other);
    if (request.doneAt) throw new RequestRefusedError("that task is finished: resume it first");
    if (target.doneAt) throw new RequestRefusedError("the task it should wait for is done already: go on with it");
    if (this.store.needs(other, id)) throw new RequestRefusedError("they would wait for each other");
    request.waits = other;
    request.blocked = undefined;
    request.wanted = true;
    this.store.save();
  }

  /** Meatspace is about to start an agent on it, since nothing goes on with it. */
  started(id: string) {
    this.must(id).startedAt = new Date().toISOString();
    this.store.save();
  }

  /** It couldn't start an agent on it. */
  startFailed(id: string, why: string) {
    const request = this.store.request(id);
    if (request) request.said = clip(oneLine(`Its agent couldn't be started: ${why}`), SAID);
    this.store.save();
  }

  /** Makes it a part of `parent`, or of nothing. */
  move(id: string, parent?: string) {
    const request = this.must(id);
    if (parent) {
      this.must(parent);
      if (this.store.isWithin(parent, id)) throw new RequestRefusedError("a task can't be a part of itself");
      if (this.store.needs(id, parent)) throw new RequestRefusedError("it waits for that task to be done");
    }
    request.parent = parent;
    this.store.save();
  }

  /** The user changes it, or a linked one's (`link`). */
  change(id: string, { title, done }: ChangeRequest, link?: string) {
    const request = this.must(id);
    // Else finishing and reopening would get past what can be added.
    if (link !== undefined && done === false && request.doneAt && request.link !== undefined)
      this.roomOverLink(request.home);
    if (title !== undefined) {
      request.title = oneLine(title);
      request.byUser = true;
      request.link = link;
    }
    this.edited(request, link);
    if (done === true) this.finish(id, undefined, link);
    // Its card may be from before it was reopened: that doesn't start it once more.
    if (done === false && request.doneAt) this.store.reopen(request);
    this.store.save();
  }

  /** All of it is done. `by`: the space whose agent says so, if not the user; `link`: the linked user's. */
  finish(id: string, by?: string, link?: string) {
    const request = this.must(id);
    if (request.doneAt) return;
    this.settle(id, by, link);
    this.store.close(request, new Date().toISOString());
    this.store.save();
  }

  /** `by`: as for `finish`. */
  remove(id: string, by?: string, link?: string) {
    const request = this.must(id);
    this.settle(id, by, link);
    if (!by) this.edited(request, link);
    this.store.remove(id);
    this.store.save();
  }

  /**
   * Nothing is needed of the user any more for a request that's over: takes the marker off spaces that have it for that.
   * An agent's word only does so for its own space, and where it blocked that very request: the marker may be about something else.
   * A linked user's only for spaces their link is shown.
   */
  private settle(id: string, by?: string, link?: string) {
    const { spaces } = this.opts;
    for (const { id: space } of spaces.list()) {
      const over = by ? space === by && this.store.request(id)?.blocked?.space === by : true;
      if (!over || !this.reaches(link, space) || this.workOf(space).needs?.request !== id) continue;
      spaces.change(space, { settings: { needsYou: false } }, TASK_OVER);
    }
  }

  /** How the space's work stands, as its agent on `host` is about to be told it. `once` runs what it's given when the agent has it. */
  tell(spaceId: string, host?: string, once: Once = (told) => told()) {
    // A turn of a space just deleted must not fail for this.
    const work = this.store.data.spaces[spaceId];
    const edits = work?.userEdits;
    if (work && edits)
      once(() => {
        // Not if the user changed something again meanwhile.
        if (work.userEdits === edits) work.userEdits = undefined;
        this.store.save();
      });
    const current = this.open(work?.request);
    return {
      // Another machine isn't told what a space elsewhere is asked for.
      current: current && (!host || current.home === spaceId) ? current : undefined,
      others: this.requests.filter((r) => r.home === spaceId && !r.doneAt && r !== current),
      // Only in this space's agent's own words.
      blocked: this.blockedIn(spaceId),
      userEdited: !!edits,
    };
  }

  /** Whether what's done over a link (`link`, if it is) may touch the space: only one the link is shown. */
  private reaches(link: string | undefined, spaceId: string): boolean {
    return link === undefined || !this.opts.linkRefuses?.({ link, spaceId });
  }

  private roomOverLink(spaceId: string) {
    const added = this.requests.filter((r) => r.home === spaceId && !r.doneAt && r.link !== undefined);
    if (added.length >= MAX_OPEN)
      throw new RequestRefusedError(
        "That space has too many open tasks added over a link. Finish or remove some of them first.",
      );
  }

  private must(id: string): StoredRequest {
    const request = this.store.request(id);
    if (!request) throw new RequestNotFoundError("that task is no longer there");
    return request;
  }

  private open(id?: string): StoredRequest | undefined {
    const request = this.store.request(id);
    return request?.doneAt ? undefined : request;
  }

  private homeOf(spaceId: string) {
    const { name, settings } = this.opts.spaces.get(spaceId);
    return { id: spaceId, name, color: settings.color };
  }

  private isMarked(spaceId: string) {
    const { spaces } = this.opts;
    return spaces.has(spaceId) && !!spaces.get(spaceId).settings.needsYou;
  }

  /** The user changed the request: its space's agent is told, and any that's on it. */
  private edited(request: StoredRequest, link?: string) {
    for (const { id } of this.opts.spaces.list())
      if (this.reaches(link, id) && (id === request.home || this.store.data.spaces[id]?.request === request.id))
        this.store.space(id).userEdits = (this.store.space(id).userEdits ?? 0) + 1;
  }

  /**
   * Once, on the first start that starts what's left: notes which agents were stopped in their last turn before stops
   * were kept, so that none of those is started. `stoppedAt`: when an agent was, by the log.
   */
  noteOldStops(stoppedAt: (sessionId: string) => string | undefined) {
    if (this.store.data.stopsNoted) return;
    for (const { spaceId, id } of this.opts.agents.list()) {
      const at = spaceId && this.opts.spaces.has(spaceId) ? stoppedAt(id) : undefined;
      if (!spaceId || !at) continue;
      const work = this.store.space(spaceId);
      work.stopped ??= at;
      const on = this.store.request(work.request);
      if (on && !on.doneAt) on.stopped ??= at;
    }
    this.store.data.stopsNoted = true;
    this.store.save();
  }

  // What happens in the spaces.

  private heard(e: AgentEvent) {
    const { agents, spaces } = this.opts;
    if (!["user_message", "turn_start", "steered", "turn_end", "crashed", "stopped"].includes(e.type) || !("id" in e))
      return;
    const session = agents.get(e.id);
    const spaceId = session?.spaceId;
    if (!spaceId || !spaces.has(spaceId)) return;
    const work = this.store.space(spaceId);
    const at = new Date().toISOString();
    // One that only waits so far comes again when it's delivered; one into a turn didn't start it.
    if (e.type === "user_message" && !e.waiting && session.state !== "running") work.title = clip(oneLine(e.text), 200);
    if (e.type === "user_message" && !e.waiting) work.request ??= work.before;
    if (e.type === "turn_start") {
      work.startedAt = at;
      work.stopped = undefined;
    }
    if ((e.type === "turn_start" || e.type === "steered") && e.about) {
      const { request, title, fromHost } = e.about;
      const isForeign = !!fromHost && !this.opts.levels.sameSide(originOf(session), fromHost);
      const to = this.landing(spaceId, request);
      // Another machine only puts a space here on an open request that belongs to it: one under that can be its own.
      // One about nothing leaves the turn it goes into on what that's about.
      const moves = isForeign ? this.open(to)?.home === spaceId : !!request || e.type === "turn_start";
      if (moves) putOn(work, to);
      if (e.type === "turn_start") work.title = title && !isForeign ? clip(oneLine(title), 200) : undefined;
    }
    const on = this.store.request(work.request);
    if (e.type === "turn_start" && on) on.stopped = undefined;
    if (e.type === "stopped") {
      work.stopped = at;
      if (on && !on.doneAt) on.stopped = at;
    }
    if (e.type === "turn_end" || e.type === "crashed") {
      work.endedAt = at;
      work.byUser = (e.type === "turn_end" && e.fromUser) || undefined;
      if (on) on.workedAt = at;
      if (on && e.type === "turn_end")
        on.said = (e.reply && clip(withoutMarkers(askedIn(replyEnd(e.reply, SAID))), SAID)) || undefined;
    }
    this.store.save();
  }

  /** A part of an open request ends with its space; any other goes to a space that's still at work on it, or ends too. */
  private spacesDeleted(ids: Set<string>) {
    const { spaces, agents, inbox } = this.opts;
    const now = new Date().toISOString();
    const atWork = (id: string) => {
      const agent = agents.ofSpace(id);
      if (!agent) return [];
      const { request, needs } = this.workOf(id);
      const busy = agent.state === "running" || agent.background ? request : undefined;
      const blocked = this.blockedIn(id).map((r) => r.id);
      return [busy, needs?.request, ...blocked, ...inbox.waiting(agent.id).map((e) => e.request)];
    };
    const helpers = spaces.list().filter((s) => !ids.has(s.id));
    for (const request of [...this.requests]) {
      if (!ids.has(request.home)) continue;
      const over = request.doneAt || this.store.upFrom(request.parent).some((r) => !r.doneAt);
      const helper = over
        ? undefined
        : helpers.find((s) => atWork(s.id).some((on) => on && this.store.isWithin(on, request.id)));
      const { id, name, color } = this.homeOf(helper?.id ?? request.home);
      Object.assign(request, { home: id, homeName: name, homeColor: color });
      if (!request.doneAt && !helper) this.store.close(request, now, "space_deleted");
    }
    for (const id of ids) {
      // What it asked went with it.
      for (const r of this.requests) if (r.blocked?.space === id) r.blocked = undefined;
      delete this.store.data.spaces[id];
    }
    this.store.save();
  }

  /** See handover/state.ts. */
  handover() {
    return this.store.handover();
  }
}

function putOn(work: SpaceWork, request?: string) {
  work.before = request ? undefined : (work.request ?? work.before);
  work.request = request;
}
