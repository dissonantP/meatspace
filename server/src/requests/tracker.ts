import { randomUUID } from "node:crypto";
import type { ChangeRequest } from "@meatspace/shared";
import type { AgentEvent, AgentManager } from "../agents/manager";
import type { InboxStore } from "../chain/inbox";
import type { SpaceStore } from "../spaces/store";
import { oneLine } from "../spaces/task-list";
import { RequestStore, type StoredRequest } from "./store";

export class RequestNotFoundError extends Error {}

/** The most open requests an agent can bring a space to. */
const MAX_OPEN = 30;
/** How long a finished request is still listed for its space's agent. */
const RECENT_MS = 2 * 24 * 3600_000;

type TrackerOptions = {
  dataDir: string;
  spaces: SpaceStore;
  agents: AgentManager;
  inbox: InboxStore;
};

/** How a space stands: the open requests its agent is on, its last turn, and what it needs the user for, if it's marked. */
export type WorkOf = {
  on: string[];
  startedAt?: string | undefined;
  endedAt?: string | undefined;
  /** `for`: the open requests that wait for the user. */
  needs?: { for: string[]; what?: string | undefined; at?: string | undefined } | undefined;
};

/**
 * Keeps the user's requests. The agent of the space they asked makes and finishes them, with the `tracker` tool; the
 * rest is followed here. Each message of the user's has an id, its ask, which goes on to whatever its turn hands to
 * other agents, so their turns are known to be about the same request. Until the agent says what a message is about,
 * that's what its space was on before.
 */
export class Tracker {
  private readonly store: RequestStore;

  constructor(private readonly opts: TrackerOptions) {
    this.store = new RequestStore(opts.dataDir);
    opts.agents.on((e) => this.heard(e));
    opts.spaces.onDelete((ids) => this.spacesDeleted(ids));
  }

  /** The asks an agent's turn is about, for what it hands on. */
  asksOf(sessionId: string): string[] {
    const spaceId = this.opts.agents.get(sessionId)?.spaceId;
    return [...((spaceId && this.store.data.spaces[spaceId]?.asks) || [])];
  }

  get requests(): readonly StoredRequest[] {
    return this.store.data.requests;
  }

  resolve(asks?: string[]): string[] {
    return this.store.resolve(asks);
  }

  workOf(spaceId: string): WorkOf {
    const { asks, startedAt, endedAt, needs } = this.store.data.spaces[spaceId] ?? {};
    const on = this.resolve(asks).filter((id) => this.store.isOpen(id));
    if (!this.isMarked(spaceId)) return { on, startedAt, endedAt };
    const named = needs && this.store.isOpen(needs.request) ? needs : undefined;
    return {
      on,
      startedAt,
      endedAt,
      needs: named ? { for: [named.request], what: named.what, at: named.at } : { for: on, at: endedAt },
    };
  }

  /** The requests a space was asked for, open or finished lately. */
  of(spaceId: string): StoredRequest[] {
    const since = new Date(Date.now() - RECENT_MS).toISOString();
    return this.requests.filter((r) => r.home === spaceId && (!r.doneAt || r.doneAt > since));
  }

  /** Whether the space has as many open requests as an agent can bring it to. */
  isFull(spaceId: string): boolean {
    return this.requests.filter((r) => r.home === spaceId && !r.doneAt).length >= MAX_OPEN;
  }

  /** A new request, which the space's agent, on `host`, is on from now. */
  add(spaceId: string, title: string, host?: string): StoredRequest {
    const now = new Date().toISOString();
    const { name, settings } = this.opts.spaces.get(spaceId);
    const request = this.store.add({ id: spaceId, name, color: settings.color }, title, now, host);
    this.setAbout(spaceId, request.id, now);
    this.store.save();
    return request;
  }

  /** The space's agent goes on with a request, finished or not. */
  resume(spaceId: string, id: string) {
    const request = this.must(id);
    if (request.doneAt) this.store.reopen(request);
    this.setAbout(spaceId, id, new Date().toISOString());
    this.store.save();
  }

  /** The agent `by` of the space needs the user for a request, which marks the space until they write or that's settled. */
  block(spaceId: string, id: string, what: string, by: string) {
    this.must(id);
    this.opts.spaces.change(spaceId, { settings: { needsYou: true } }, by);
    this.store.space(spaceId).needs = { request: id, what: oneLine(what), at: new Date().toISOString() };
    this.store.save();
  }

  /** The user changes it. */
  change(id: string, { title, done }: ChangeRequest) {
    const request = this.must(id);
    if (title !== undefined) {
      request.title = oneLine(title);
      request.byUser = true;
    }
    if (done === true) this.finish(id);
    if (done === false) this.store.reopen(request);
    this.store.save();
  }

  /** All of it is done. `by`: the space whose agent says so, if not the user. */
  finish(id: string, by?: string) {
    const request = this.must(id);
    if (request.doneAt) return;
    this.settle(id, by);
    this.store.close(request, new Date().toISOString());
    this.store.save();
  }

  /** `by`: as for `finish`. */
  remove(id: string, by?: string) {
    this.must(id);
    this.settle(id, by);
    this.store.remove(id);
    this.store.save();
  }

  /**
   * Nothing is needed of the user any more for a request that's over: takes the marker off spaces that have it for that.
   * An agent's word only does so for its own space, and where it blocked that very request: the marker may be about something else.
   */
  private settle(id: string, by?: string) {
    const { spaces } = this.opts;
    for (const { id: space } of spaces.list()) {
      const waits = this.workOf(space).needs?.for ?? [];
      const over = by ? space === by && this.store.space(space).needs?.request === id : waits.length === 1;
      if (over && waits.includes(id)) spaces.change(space, { settings: { needsYou: false } });
    }
  }

  private must(id: string): StoredRequest {
    const request = this.store.request(id);
    if (!request) throw new RequestNotFoundError("that request is no longer there");
    return request;
  }

  private isMarked(spaceId: string) {
    const { spaces } = this.opts;
    return spaces.has(spaceId) && !!spaces.get(spaceId).settings.needsYou;
  }

  /** The messages the space's turn is about are about request `id`: instead of what was assumed, or beside what was said. */
  private setAbout(spaceId: string, id: string, at: string) {
    const work = this.store.space(spaceId);
    const written = work.asks.flatMap((a) => {
      const ask = this.store.data.asks[a];
      return ask?.space === spaceId ? [ask] : [];
    });
    const assumed = written.filter((a) => a.assumed);
    for (const ask of assumed) {
      ask.requests = [id];
      ask.assumed = undefined;
    }
    if (assumed.length) return;
    const last = written.at(-1);
    if (last) {
      last.requests = [...new Set([...last.requests, id])];
      return;
    }
    // Nothing the user wrote here started the turn.
    const ask = randomUUID();
    this.store.addAsk(ask, { at, space: spaceId, requests: [id] });
    work.asks = [...work.asks, ask];
  }

  // What happens in the spaces.

  private heard(e: AgentEvent) {
    const { agents, spaces } = this.opts;
    if (!["user_message", "turn_start", "steered", "turn_end", "crashed"].includes(e.type) || !("id" in e)) return;
    const spaceId = agents.get(e.id)?.spaceId;
    if (!spaceId || !spaces.has(spaceId)) return;
    const work = this.store.space(spaceId);
    const at = new Date().toISOString();
    // A message that only waits so far comes again when it's delivered.
    if (e.type === "user_message" && e.ask && !e.waiting && !this.store.data.asks[e.ask])
      this.store.addAsk(e.ask, { at, space: spaceId, requests: this.workOf(spaceId).on, assumed: true });
    if (e.type === "turn_start") {
      work.startedAt = at;
      if (e.asks) work.asks = e.asks;
    }
    if (e.type === "steered") work.asks = [...new Set([...work.asks, ...e.asks])];
    if (e.type === "turn_end" || e.type === "crashed") {
      work.endedAt = at;
      for (const id of this.resolve(work.asks)) {
        const request = this.store.request(id);
        if (request) request.workedAt = at;
      }
    }
    // Settled, so a later marker is about something else.
    if (!this.isMarked(spaceId)) work.needs = undefined;
    this.store.save();
  }

  /** What was asked in these spaces goes to a space that's still at work on it, or ends with them. */
  private spacesDeleted(ids: Set<string>) {
    const { spaces, agents, inbox } = this.opts;
    const now = new Date().toISOString();
    const atWork = (id: string) => {
      const agent = agents.ofSpace(id);
      if (!agent) return [];
      const { on, needs } = this.workOf(id);
      const busy = agent.state === "running" || agent.background ? on : [];
      return [...busy, ...(needs?.for ?? []), ...this.resolve(inbox.waiting(agent.id).flatMap((e) => e.asks ?? []))];
    };
    const helpers = spaces.list().filter((s) => !ids.has(s.id));
    for (const request of this.requests) {
      if (!ids.has(request.home)) continue;
      const helper = request.doneAt ? undefined : helpers.find((s) => atWork(s.id).includes(request.id));
      const { id, name, settings } = helper ?? spaces.get(request.home);
      request.home = id;
      request.homeName = name;
      request.homeColor = settings.color;
      if (!request.doneAt && !helper) this.store.close(request, now, "space_deleted");
    }
    for (const id of ids) delete this.store.data.spaces[id];
    this.store.save();
  }
}
