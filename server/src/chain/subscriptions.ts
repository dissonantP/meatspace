import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentSession,
  BriefingCursor,
  type CreateSubscriptionRequest,
  type HearAboutSubspaces,
  type PendingBriefing,
  Subscription,
  type SubscriptionDelivery,
  SubscriptionList,
} from "@meatspace/shared";
import { z } from "zod";
import type { RecordActivity } from "../activity/log";
import type { AgentEvent, AgentManager, Briefing } from "../agents/manager";
import { addNew, type SpaceState } from "../handover/state";
import { writeJsonFile } from "../json-file";
import type { MachineLevels } from "../machines/levels";
import { cronEvery } from "../schedule/cron";
import type { Scheduler } from "../schedule/scheduler";
import type { SpaceStore } from "../spaces/store";
import { type Briefings, changeCount, turnsIn } from "./briefings";
import type { Chain } from "./chain";

/** A subscription that can't be made as asked; the message says why. */
export class SubscriptionError extends Error {}
export class SubscriptionNotFoundError extends Error {}

export type SubscriptionsOptions = {
  spaces: SpaceStore;
  agents: AgentManager;
  briefings: Briefings;
  chain: Chain;
  scheduler: Scheduler;
  record: RecordActivity;
  levels: MachineLevels;
  dataDir: string;
};

const Cursors = z.record(z.string(), BriefingCursor);
/** A built-in subscription's id: a space's, by its agent on its subtree. */
const spaceSubscriptionId = (spaceId: string) => `space:${spaceId}`;
const jobId = (id: string) => `subscription:${id}`;

/**
 * Subscriptions: what each agent hears about. Each is a watcher, a scope and a delivery mode (see
 * @meatspace/shared's Subscription), with its own cursor. A space's agent has a built-in one on
 * the space's subtree (its own turns aren't in it), delivered as the space's "Hear about
 * subspaces" says (With next message, On a schedule, Once enough has changed); the rest are kept
 * in `<data>/subscriptions.json`.
 *
 * - On the next prompt: the briefing goes on top of the watcher's next prompt (any, but a slash
 *   command), and the cursor moves only once the prompt is taken.
 * - On a schedule, or once a number of turns have ended (or crashed) in scope: the briefing goes to
 *   the watcher's inbox and the cursor moves as it's posted. It never wakes the watcher: it waits
 *   there for its next prompt. Nothing is posted when nothing changed.
 *
 * A subscription's cursor starts when it's made, so it hears about what happens after. A built-in
 * one's starts with the agent's first prompt (which has no briefing), or as the space is set to a
 * mode that posts to the inbox. A space set to Never hears nothing, and its cursor is dropped as it's set, so
 * a space set back starts afresh. Cursors are kept in `<data>/briefings.json`.
 */
export class Subscriptions {
  private readonly file: string;
  private readonly cursorsFile: string;
  private stored: Subscription[];
  private cursors: Record<string, BriefingCursor>;
  /** Where a subscription's last briefing that failed to get a summary started: the next one summarizes from there. */
  private owed: Record<string, BriefingCursor>;
  private readonly owedFile: string;
  /** How long a failed summary waits before its retry, by subscription, doubling while it keeps failing. */
  private readonly retryAfter = new Map<string, number>();
  /** Inbox briefings being written, with whether another check came in meanwhile. */
  private readonly pushing = new Map<string, { again: boolean }>();

  constructor(private readonly opts: SubscriptionsOptions) {
    this.file = join(opts.dataDir, "subscriptions.json");
    // Named for the managers' briefings whose cursors it held before subscriptions.
    this.cursorsFile = join(opts.dataDir, "briefings.json");
    this.stored = existsSync(this.file) ? SubscriptionList.parse(JSON.parse(readFileSync(this.file, "utf8"))) : [];
    this.cursors = existsSync(this.cursorsFile)
      ? Cursors.parse(JSON.parse(readFileSync(this.cursorsFile, "utf8")))
      : {};
    this.owedFile = join(opts.dataDir, "owed-summaries.json");
    this.owed = existsSync(this.owedFile) ? Cursors.parse(JSON.parse(readFileSync(this.owedFile, "utf8"))) : {};
  }

  /** Starts delivering on schedules and thresholds; the returned function stops it. */
  start(): () => void {
    // A built-in one with no cursor yet is scheduled as it begins.
    for (const s of this.list()) if (s.id in this.cursors) this.schedule(s);
    const off = this.opts.agents.on((e) => this.onEvent(e));
    const offHearing = this.opts.spaces.onHearingChange((space) => this.hearingChanged(space.id));
    // The scheduler's own stop clears its timers; removing the jobs here would forget their clocks.
    return () => {
      off();
      offHearing();
    };
  }

  /** Every subscription: the built-in ones, then the rest, oldest first. */
  list(): Subscription[] {
    return [...this.builtIns(), ...this.stored];
  }

  create(req: CreateSubscriptionRequest): Subscription {
    const { agents } = this.opts;
    if (!agents.get(req.watcher)) throw new SubscriptionError(`no agent session ${req.watcher}`);
    if (this.deaf(req.watcher))
      throw new SubscriptionError("only agents on Meatspace's own machine, or on one with full access, get briefings");
    const { scope } = req;
    if (scope.kind === "space" && !this.opts.spaces.has(scope.spaceId))
      throw new SubscriptionError(`no space ${scope.spaceId}`);
    if (scope.kind === "session" && !agents.get(scope.sessionId))
      throw new SubscriptionError(`no agent session ${scope.sessionId}`);
    if (scope.kind === "session" && scope.sessionId === req.watcher)
      throw new SubscriptionError("a session can't watch itself");
    const sub = Subscription.parse({ ...req, id: randomUUID(), createdAt: new Date().toISOString() });
    this.stored = [...this.stored, sub];
    this.begin(sub);
    return sub;
  }

  remove(id: string) {
    if (!this.has(id)) {
      if (this.list().some((s) => s.id === id))
        throw new SubscriptionError("a space's own subscription goes with its agent");
      throw new SubscriptionNotFoundError(`no subscription ${id}`);
    }
    this.stored = this.stored.filter((s) => s.id !== id);
    this.save();
    this.dropCursor(id);
    this.opts.scheduler.remove(jobId(id));
  }

  /** Moves every subscription of `from`'s, and every one that follows it, to `to`, which takes over from it. */
  handOver(from: string, to: string) {
    const moved = (id: string) => (id === from ? to : id);
    this.stored = this.stored.map((s) => ({
      ...s,
      watcher: moved(s.watcher),
      ...(s.scope.kind === "session" ? { scope: { ...s.scope, sessionId: moved(s.scope.sessionId) } } : {}),
    }));
    this.save();
  }

  /**
   * Removes every subscription of an ended agent's, and every one that follows it. A space's next
   * agent starts its built-in cursor afresh.
   */
  forget(session: Pick<AgentSession, "id" | "spaceId">) {
    for (const s of this.stored)
      if (s.watcher === session.id || (s.scope.kind === "session" && s.scope.sessionId === session.id))
        this.remove(s.id);
    if (!session.spaceId) return;
    const id = spaceSubscriptionId(session.spaceId);
    this.dropCursor(id);
    this.opts.scheduler.remove(jobId(id));
  }

  /**
   * The briefings for a prompt to `watcher`, from its subscriptions delivered on its next prompt,
   * each with its own cursor, which moves when the prompt is taken. The prompt also begins its
   * space's built-in subscription, if that one posts to the inbox and hasn't begun.
   */
  async prepare(watcher: string, { plain = false } = {}): Promise<Briefing | undefined> {
    if (this.deaf(watcher)) return undefined;
    const all = this.forWatcher(watcher);
    const own = all.find((s) => s.builtIn);
    if (own && !(own.id in this.cursors)) this.begin(own);
    const subs = all.filter((s) => s.delivery.mode === "next_prompt");
    // Briefings posted for a schedule or a threshold wait for the prompt too.
    const held = this.opts.chain.heldBriefings(watcher);
    if (subs.length === 0 && held.length === 0) return undefined;
    const snapshots: Record<string, BriefingCursor> = {};
    const owed: Record<string, BriefingCursor | undefined> = { ...this.owed };
    const quotes = held.flatMap((e) => e.quotes ?? []);
    const texts = await Promise.all(
      subs.map(async (s) => {
        const { now, from, found, newer } = await this.pull(s, plain);
        snapshots[s.id] = now;
        if (!from || !found) {
          delete owed[s.id];
          return undefined;
        }
        const {
          text,
          summarized,
          quotes: hosts,
        } = await this.opts.briefings.write(watcher, found, from, {
          since: from === this.cursors[s.id] ? "your last turn" : "your last briefing with a summary",
          factsFrom: newer,
          plain,
          ...(s.builtIn ? {} : { subscription: s.id }),
        });
        if (summarized) delete owed[s.id];
        else owed[s.id] = from;
        quotes.push(...hosts);
        return text;
      }),
    );
    const withdrawn = () => !this.opts.levels.allHeard(quotes);
    // The user silenced a machine while it was written.
    if (withdrawn()) return this.prepare(watcher, { plain });
    const text = [...held.map((e) => e.text), ...texts].filter(Boolean).join("\n\n");
    return {
      ...(text ? { text } : {}),
      withdrawn,
      accept: () => {
        this.opts.chain.briefingsTaken(held);
        this.cursors = { ...this.cursors, ...snapshots };
        for (const s of subs) this.setOwed(s.id, owed[s.id]);
        this.save();
      },
    };
  }

  /**
   * What the briefing on top of `watcher`'s next prompt would cover, without writing it; undefined
   * when none would go.
   */
  pendingBriefing(watcher: string): PendingBriefing | undefined {
    const changes = this.forWatcher(watcher)
      .filter((s) => s.delivery.mode === "next_prompt")
      .flatMap((s) => this.peek(s)?.changes ?? []);
    const agents = new Set(changes.map((c) => c.session.id)).size;
    const count = changes.reduce((n, c) => n + changeCount(c), 0);
    return agents ? { agents, changes: count } : undefined;
  }

  /** Where the subscription's scope stands now, its cursor, and what changed between them (rolling up what's below a space first). */
  private async pull(sub: Subscription, plain = false) {
    const { briefings } = this.opts;
    const now = briefings.snapshot();
    const cursor = this.cursors[sub.id];
    const owed = this.owed[sub.id];
    // After a briefing whose summary failed, the summary starts where that one did; the facts only after it.
    const from = cursor && owed && owed.pos < cursor.pos ? owed : cursor;
    const floor = sub.scope.kind === "space" ? this.lowestCursor(sub.scope.spaceId) : undefined;
    // Plain: from the log alone, with no roll-ups of what's under the subspaces, which are summaries to write.
    const read = async (c: BriefingCursor) =>
      plain ? briefings.changes(sub.watcher, sub.scope, c) : briefings.pull(sub.watcher, sub.scope, c, now, floor);
    const found = from ? await read(from) : undefined;
    const newer = from && from !== cursor && cursor ? await read(cursor) : undefined;
    return { now, cursor, from, found, newer };
  }

  /** What changed, read from the log alone, without rolling anything up: for counting. */
  private peek(sub: Subscription) {
    const cursor = this.cursors[sub.id];
    return cursor ? this.opts.briefings.changes(sub.watcher, sub.scope, cursor) : undefined;
  }

  private has(id: string) {
    return this.stored.some((s) => s.id === id);
  }

  /** Begins a subscription: its cursor from now, and its schedule. */
  private begin(sub: Subscription) {
    this.cursors = { ...this.cursors, [sub.id]: this.opts.briefings.snapshot() };
    this.save();
    this.schedule(sub);
  }

  /**
   * A space's "Hear about subspaces" changed: Never drops its cursor; a mode that posts to the inbox
   * starts the cursor if there isn't one, and the schedule afresh.
   */
  private hearingChanged(spaceId: string) {
    const id = spaceSubscriptionId(spaceId);
    this.opts.scheduler.remove(jobId(id));
    if (this.hearingOf(spaceId)?.mode === "never") return this.dropCursor(id);
    const sub = this.list().find((s) => s.id === id);
    if (!sub || sub.delivery.mode === "next_prompt") return;
    if (id in this.cursors) this.schedule(sub);
    else this.begin(sub);
  }

  /** A briefing reports other spaces' work, which an agent on another machine can't read unless it has full access. */
  private deaf(watcher: string) {
    return !this.opts.levels.trusted(this.opts.agents.get(watcher));
  }

  /** The watcher's subscriptions: its space's built-in one first, if it has one. */
  private forWatcher(watcher: string): Subscription[] {
    if (this.deaf(watcher)) return [];
    const session = this.opts.agents.get(watcher);
    const own = session ? this.builtIn(session) : undefined;
    return [...(own ? [own] : []), ...this.stored.filter((s) => s.watcher === watcher)];
  }

  /** The built-in subscriptions of every space agent that hears about its subspaces. */
  private builtIns(): Subscription[] {
    return this.opts.agents.list().flatMap((session) => {
      const sub = this.builtIn(session);
      return sub ? [sub] : [];
    });
  }

  private builtIn(session: AgentSession): Subscription | undefined {
    const { spaceId } = session;
    const delivery = spaceId ? this.delivery(spaceId) : undefined;
    if (!spaceId || !delivery || !this.opts.levels.trusted(session)) return undefined;
    return {
      id: spaceSubscriptionId(spaceId),
      watcher: session.id,
      scope: { kind: "space", spaceId },
      delivery,
      createdAt: session.createdAt,
      builtIn: true,
    };
  }

  /** How a space's built-in subscription delivers, from its "Hear about subspaces"; none for Never. */
  private delivery(spaceId: string): SubscriptionDelivery | undefined {
    const hearing = this.hearingOf(spaceId);
    switch (hearing?.mode) {
      case undefined:
      case "never":
        return undefined;
      case "with-next-message":
        return { mode: "next_prompt" };
      case "schedule":
        return { mode: "schedule", schedule: hearing.schedule };
      case "after-turns":
        return { mode: "threshold", turns: hearing.turns };
    }
  }

  /**
   * How the space hears about its subspaces: its own setting, else With next message, the default;
   * undefined for a space that's gone.
   */
  private hearingOf(spaceId: string): HearAboutSubspaces | undefined {
    if (!this.opts.spaces.has(spaceId)) return undefined;
    return this.opts.spaces.get(spaceId).settings.hearAboutSubspaces ?? { mode: "with-next-message" };
  }

  private dropCursor(id: string) {
    if (!(id in this.cursors)) return;
    const { [id]: _, ...rest } = this.cursors;
    this.cursors = rest;
    this.setOwed(id, undefined);
    this.save();
  }

  private schedule(sub: Subscription) {
    if (sub.delivery.mode !== "schedule") return;
    this.opts.scheduler.set(jobId(sub.id), cronEvery(sub.delivery.schedule), () => this.push(sub.id));
  }

  /** Threshold subscriptions count again when a session in their scope ends a turn or crashes. */
  private onEvent(e: AgentEvent) {
    if (e.type !== "turn_end" && e.type !== "crashed") return;
    for (const s of this.list())
      if (s.delivery.mode === "threshold" && this.opts.briefings.covers(s.watcher, s.scope, e.id)) void this.push(s.id);
  }

  /**
   * Posts subscription `id`'s briefing to its watcher's inbox if anything changed (and, for a
   * threshold, enough did). A check while one is being written runs again after it.
   */
  private async push(id: string) {
    const running = this.pushing.get(id);
    if (running) {
      running.again = true;
      return;
    }
    const state = { again: false };
    this.pushing.set(id, state);
    const live = () => this.list().find((s) => s.id === id);
    const sub = live();
    try {
      if (!sub || !this.opts.agents.get(sub.watcher) || this.deaf(sub.watcher)) return;
      const { now, from, found, newer } = await this.pull(sub);
      if (!from || !found) {
        this.setOwed(id, undefined);
        return;
      }
      if (sub.delivery.mode === "threshold" && turnsIn(found) < sub.delivery.turns) return;
      const { text, summarized, quotes } = await this.opts.briefings.write(sub.watcher, found, from, {
        since: from === this.cursors[id] ? "the last briefing" : "the last briefing with a summary",
        factsFrom: newer,
        ...(sub.builtIn ? {} : { subscription: id }),
      });
      // Gone, or now someone else's (a space's next agent), while it was written.
      if (live()?.watcher !== sub.watcher) return;
      // The user silenced a machine meanwhile: written again without its words.
      if (!this.opts.levels.allHeard(quotes)) {
        state.again = true;
        return;
      }
      this.cursors = { ...this.cursors, [id]: now };
      this.setOwed(id, summarized ? undefined : from);
      if (!summarized) this.retryLater(id);
      else this.retryAfter.delete(id);
      this.save();
      this.opts.chain.send({ to: sub.watcher, from: null, kind: "briefing", subscription: id, text, quotes });
    } catch (e) {
      if (sub) this.opts.record(sub.watcher, { type: "error", message: `subscription ${id}: ${(e as Error).message}` });
    } finally {
      this.pushing.delete(id);
      if (state.again) void this.push(id);
    }
  }

  private setOwed(id: string, from: BriefingCursor | undefined) {
    if (from) this.owed = { ...this.owed, [id]: from };
    else if (id in this.owed) {
      const { [id]: _, ...rest } = this.owed;
      this.owed = rest;
    }
  }

  /** A briefing posted without its summary: tries the stretch again shortly, waiting longer each time it fails. */
  private retryLater(id: string) {
    const wait = Math.min((this.retryAfter.get(id) ?? 60_000) * 2, 60 * 60_000);
    this.retryAfter.set(id, wait);
    setTimeout(() => void this.push(id), wait).unref();
  }

  private save() {
    writeJsonFile(this.file, this.stored);
    writeJsonFile(this.cursorsFile, this.cursors);
    writeJsonFile(this.owedFile, this.owed);
    this.opts.briefings.prune((spaceId) => this.lowestCursor(spaceId));
  }

  /** The lowest cursor among the subscriptions on a space, which read the chunks of the spaces under it. */
  private lowestCursor(spaceId: string): BriefingCursor | undefined {
    const cursors = this.list().flatMap((s) => {
      const cursor = this.cursors[s.id];
      const owed = this.owed[s.id];
      return s.scope.kind === "space" && s.scope.spaceId === spaceId && cursor
        ? [owed && owed.pos < cursor.pos ? owed : cursor]
        : [];
    });
    return cursors.sort((a, b) => a.pos - b.pos)[0];
  }

  /**
   * See handover/state.ts. Only those with both ends handed go (a role's scope goes with its watcher): the others have
   * no one, or nothing, on one side. What arrives hears from now on. Those dropped are every one with an end handed.
   */
  handover(): SpaceState<Subscription[]> {
    return {
      schema: SubscriptionList,
      export: ({ spaces, sessions }) =>
        this.stored.filter(
          ({ watcher, scope }) =>
            sessions.has(watcher) &&
            (scope.kind === "role" ||
              (scope.kind === "space" ? spaces.has(scope.spaceId) : sessions.has(scope.sessionId))),
        ),
      import: (part, { spaces, sessions }) => {
        const arriving = part.filter(
          ({ id, watcher, scope }) =>
            sessions.has(watcher) &&
            !this.stored.some((kept) => kept.id === id) &&
            (scope.kind === "role" ||
              (scope.kind === "space"
                ? spaces.has(scope.spaceId)
                : sessions.has(scope.sessionId) && scope.sessionId !== watcher)),
        );
        this.stored = addNew(this.stored, arriving, (s) => s.id);
        for (const s of arriving) this.begin(s);
      },
      drop: ({ spaces, sessions }) => {
        const gone = this.stored.filter(
          ({ watcher, scope }) =>
            sessions.has(watcher) ||
            (scope.kind === "space" && spaces.has(scope.spaceId)) ||
            (scope.kind === "session" && sessions.has(scope.sessionId)),
        );
        for (const s of gone) this.remove(s.id);
        for (const id of spaces) {
          this.dropCursor(spaceSubscriptionId(id));
          this.opts.scheduler.remove(jobId(spaceSubscriptionId(id)));
        }
      },
    };
  }

  /** Moves every cursor that had seen all up to `from` on to `to`, over what was added in between without happening. */
  passOver(from: number, to: number) {
    this.cursors = Object.fromEntries(
      Object.entries(this.cursors).map(([id, c]) => [id, c.pos >= from && c.pos < to ? { ...c, pos: to } : c]),
    );
    this.save();
  }
}
