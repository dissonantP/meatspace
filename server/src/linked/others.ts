import { randomUUID } from "node:crypto";
import {
  LINK_LEVEL,
  LINK_LIMITS,
  LINK_PATH,
  type LinkApiCall,
  LinkChat,
  type LinkContact,
  type LinkedSpace,
  type LinkedSpaceChat,
  type LinkInfo,
  type LinkMessage,
  type LinkOutgoing,
  LinkRemoved,
  type LinkStart,
  type LinkStartAsk,
  LinkStarted,
  type LinkSync,
  LinkSynced,
  LinkTaken,
  type LinkWaiting,
} from "@meatspace/shared";
import type { z } from "zod";
import { RateLimit } from "../agents/off-machine";
import { ChainError } from "../chain/chain";
import type { InboxStore } from "../chain/inbox";
import type { SpaceDescriptions } from "../chain/space-descriptions";
import { AnswerError, type AnswerLimits, DisconnectedError, type LinkRequest } from "../machines/link";
import type { Machines } from "../machines/machines";
import type { Tracker } from "../requests/tracker";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceStore } from "../spaces/store";
import { heardNews, type LinkNews } from "./heard";
import { behind, levelSaid } from "./level";
import { HOST_KEY, LinkedError, type Links, unapproved } from "./links";
import { callInit } from "./operate";
import { freeName } from "./served";
import { type LinkRecord, NOTHING, type Sender, type Sent } from "./store";
import { answerTo, type LinkedWorkers } from "./workers";

/** How often a link is asked what's new, and one that didn't answer is tried again. */
const EVERY_MS = 3000;
const RETRY_MS = 30_000;
/** How many sent messages and collected ones are remembered, for each link. */
const SENT = 100;
/** How many of agents' messages keep where their answers go: far more than the messages themselves are kept. */
const ANSWERABLE = 5000;
const TAKEN = 500;
const CHATS_KEPT = 20;
/** How much of the name the other side gives an agent is shown. */
const SENDER = 60;
/** A sync or a chat is some text from each of many spaces. */
export const ANSWER = { bytes: 8 * 1024 * 1024, ms: 15_000 };

export type { Sender };

/** What asks the other end of a link: its Meatspace's link routes, whichever way it's reached. */
export type Channel = <T>(path: string, schema: z.ZodType<T>, init?: LinkRequest, limits?: AnswerLimits) => Promise<T>;

export type OthersOptions = {
  /** Calls the other end of a link of its own, while it's connected. */
  peerFetch?: (id: string) => ((path: string, init: LinkRequest) => Promise<Response>) | undefined;
  links: Links;
  machines: Pick<Machines, "ask" | "connected" | "fetch" | "has" | "wake" | "asleep" | "list" | "on">;
  /** The connection of a link this side dials or the other does, while it's up. */
  peers: (link: string) => Channel | undefined;
  spaces: SpaceStore;
  spaceAgents: SpaceAgents;
  inbox: InboxStore;
  descriptions: SpaceDescriptions;
  /** Workers across links; left out by tests that don't use them. */
  workers?: LinkedWorkers;
  /** Whose task a worker's word is about. */
  tracker?: Pick<Tracker, "requests">;
  everyMs?: number;
  /** Told what's new in the spaces of a link whose alerts are on. */
  news?: (news: LinkNews, read: () => Promise<LinkChat>) => void;
  /** Started on hold, as a copy of this Meatspace may be: it asks nothing, or it would take what's this one's. */
  onHold?: boolean;
};

/** What goes besides words: a worker to start, or a space to delete; and the id it's asked for with. */
export type Ordered = { id?: string; start?: LinkStart; remove?: string };

/** Where a message goes: a space there, or the answer to a message from there. */
export type Target = { space: string; replyTo?: string } | { replyTo: string };

function needsApproval(link: LinkRecord): string | undefined {
  const why = unapproved(link);
  return why && `the link ${link.name} needs your approval in Admin › Links: ${why}`;
}

/**
 * The asking side of the links: the other ends' spaces, messages to them, and, over a machine's client, what their
 * agents wrote for this one. What comes back is the other end's word: capped and cleaned as it's read
 * (shared/linked.ts), and trusted as far as the link says.
 */
export class Others {
  private readonly asked = new Map<string, { reachable: boolean; next: number; busy?: Promise<void> | undefined }>();
  private readonly pushing = new Map<string, Promise<void>>();
  private readonly limit = new RateLimit(60);
  /** Messages that couldn't be taken or given just now, and when to try each again. */
  private readonly later = new Map<string, number>();
  /** The last chat read of each space there that was opened, to show while it can't be reached. */
  private readonly chats = new Map<string, LinkChat>();
  /** What waits there that can't be taken yet: for which link, and for which space here. */
  private readonly held = new Map<string, { link: string; target: string }>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: OthersOptions) {
    const drop = (link: LinkRecord) => void this.dropped(link).catch((e) => console.error("a link's removal:", e));
    opts.links.on("removed", drop);
    // Another Meatspace starts with nothing: what still waited for the one before goes as with a removed link.
    opts.links.on("approved", (link) => link.changed !== HOST_KEY && drop(link));
    opts.links.on("change", (id) => this.now(id));
  }

  /** Once the machines there are have been set, as the links of those that aren't are forgotten. */
  start() {
    const every = this.opts.everyMs ?? EVERY_MS;
    this.opts.machines.on("change", (name) => {
      const link = this.opts.links.ofMachine(name);
      if (link) this.now(link.id);
    });
    this.timer = setInterval(() => this.tick(), every);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  /** Asks again at the next tick, without the wait after a failure, and tries at once what was put off. */
  now(id: string) {
    const asked = this.asked.get(id);
    if (asked) asked.next = 0;
    for (const sent of this.opts.links.get(id)?.sent ?? []) this.later.delete(sent.id);
  }

  private tick() {
    const { machines, links } = this.opts;
    for (const [id, at] of this.later) if (at <= Date.now()) this.later.delete(id);
    for (const link of links.all())
      if (link.way.kind === "client" && !machines.has(link.way.machine)) links.remove(link.id);
    const known = new Set(links.all().flatMap((l) => (l.way.kind === "client" ? [l.way.machine] : [])));
    // A machine with a client may have a Meatspace, which is linked by having added it.
    const found = machines.list().filter((m) => m.connected && !known.has(m.name));
    for (const { name } of found) void this.discover(name);
    for (const link of links.all()) {
      if (link.way.kind === "asked") continue;
      const asked = this.asked.get(link.id);
      if (!this.channel(link)) {
        if (asked) asked.reachable = false;
      } else if (!asked || Date.now() >= asked.next) void this.sync(link.id);
    }
  }

  /** The user's name for the link, while there is one. */
  linkName(linkId: string): string | undefined {
    return this.opts.links.get(linkId)?.name;
  }

  /** Where the link's Sites are: as its user typed it, or else as the other side says. */
  sitesAddress(linkId: string): string | undefined {
    const { sitesAddress, saidAddress } = this.opts.links.must(linkId);
    return sitesAddress ?? saidAddress ?? undefined;
  }

  /**
   * Calls the API of the other end of the link, for this one's user, who it lets operate it. `passive`: it's read now
   * and then, for a page that only lists, which is no reason to wake a machine or keep one awake.
   */
  async call(
    id: string,
    call: LinkApiCall,
    signal?: AbortSignal,
    passive?: boolean,
  ): Promise<{ answer: Response; name: string }> {
    const link = this.opts.links.must(id);
    const { name } = link;
    if (!link.operate) throw new LinkedError(`${name} doesn't let you operate its spaces`, 403);
    if (!passive) await this.wake(link);
    else if (link.way.kind === "client" && this.opts.machines.asleep(link.way.machine))
      throw new LinkedError(`${name} is asleep`, 503);
    const fetch = this.fetcher(link);
    const approval = needsApproval(link);
    // 503: the App asks again by itself for what didn't get there.
    if (!fetch) throw new LinkedError(approval ?? `${name} can't be reached`, approval ? 409 : 503);
    const { path, init } = callInit(call, signal);
    const answer = await fetch(path, { ...init, ...(passive && { passive }) }).catch((e) => {
      if (signal?.aborted) throw e;
      throw new LinkedError(`${name} can't be reached`, 503);
    });
    return { answer, name };
  }

  private fetcher(link: LinkRecord): ((path: string, init: LinkRequest) => Promise<Response>) | undefined {
    if (!this.opts.links.live(link)) return undefined;
    const { way } = link;
    if (way.kind === "dial" || way.kind === "accept") return this.opts.peerFetch?.(link.id);
    if (way.kind !== "client" || !this.opts.machines.connected(way.machine)) return undefined;
    return (path, init) => this.opts.machines.fetch(way.machine, `/linked${path}`, init);
  }

  /** Asks the other end of the link, while that can be done. */
  channel(link: LinkRecord): Channel | undefined {
    if (!this.opts.links.live(link)) return undefined;
    const { way } = link;
    if (way.kind === "dial" || way.kind === "accept") return this.opts.peers(link.id);
    if (way.kind !== "client" || !this.opts.machines.connected(way.machine)) return undefined;
    return (path, schema, init, limits) =>
      this.opts.machines.ask(way.machine, `/linked${path}`, schema, init, limits ?? ANSWER);
  }

  private readonly discovering = new Set<string>();

  /** Looks for a Meatspace on a machine that has no link yet; one that answers is linked. */
  async discover(machine: string): Promise<void> {
    if (this.opts.onHold || this.discovering.has(machine) || !this.opts.machines.connected(machine)) return;
    const key = `machine:${machine}`;
    if ((this.later.get(key) ?? 0) > Date.now()) return;
    this.discovering.add(machine);
    try {
      const body: LinkSync = {
        id: this.opts.links.self,
        contacts: [],
        ack: [],
        refused: [],
        holding: [],
        track: [],
        level: LINK_LEVEL,
      };
      const channel: Channel = (path, schema, init, limits) =>
        this.opts.machines.ask(machine, `/linked${path}`, schema, init, limits ?? ANSWER);
      const synced = await this.post(channel, "/sync", LinkSynced, body);
      if (synced.id === this.opts.links.self || !this.opts.machines.has(machine) || this.opts.links.ofMachine(machine))
        return;
      const link = this.opts.links.add({
        name: freeName(this.opts.links, machine),
        way: { kind: "client", machine },
        peer: synced.id,
      });
      await this.sync(link.id);
    } catch (e) {
      // No client that can, or no Meatspace there: most machines.
      if (!(e instanceof AnswerError || e instanceof DisconnectedError)) console.error(`looking on ${machine}:`, e);
      this.later.set(key, Date.now() + RETRY_MS);
    } finally {
      this.discovering.delete(machine);
    }
  }

  /** A sync that starts from how things are now, not one already under way. */
  async fresh(id: string): Promise<void> {
    await this.asked.get(id)?.busy;
    await this.sync(id);
  }

  /** Asks the other end of the link for what's new, and takes what waits there. One at a time for each. */
  sync(id: string): Promise<void> {
    if (this.opts.onHold) return Promise.resolve();
    const asked = this.asked.get(id) ?? { reachable: false, next: 0 };
    this.asked.set(id, asked);
    asked.busy ??= this.ask(id)
      .then(
        () => {
          asked.reachable = true;
          asked.next = 0;
        },
        (e) => {
          if (!(e instanceof AnswerError) && asked.reachable) console.error(`the link ${id}:`, e);
          asked.reachable = false;
          asked.next = Date.now() + RETRY_MS;
        },
      )
      .finally(() => {
        asked.busy = undefined;
      });
    return asked.busy;
  }

  private async ask(id: string) {
    const link = this.opts.links.get(id);
    const channel = link && this.channel(link);
    if (!link || !channel) throw new DisconnectedError("the link isn't connected");
    const body: LinkSync = {
      id: this.opts.links.self,
      // What a Meatspace collected from is told its agents may message.
      contacts: link.way.kind === "client" ? this.ours(link) : [],
      ack: link.ack.slice(0, 100),
      refused: link.refused.slice(0, 100),
      holding: this.holding(id),
      level: LINK_LEVEL,
      track: link.sent
        .filter((s) => ["queued", "delivered"].includes(s.state) && !s.start && s.remove === undefined)
        .slice(-100)
        .map((s) => s.id),
      ...(this.opts.workers && {
        workers: this.opts.workers.takes(link),
        made: this.opts.workers.report(link),
      }),
    };
    const synced = await this.post(channel, "/sync", LinkSynced, body);
    if (synced.id === this.opts.links.self || this.opts.links.get(id) !== link || !this.opts.links.live(link)) return;
    const before = JSON.stringify(link);
    if (link.peer !== undefined && link.peer !== synced.id) {
      // Another Meatspace than before on that machine: what was shared with that one, and sent to it, isn't this one's.
      // A link of its own waits for the user instead.
      if (link.way.kind !== "client") return void this.opts.links.pin(id, synced.id);
      this.forgetChats(id);
      this.opts.links.replaced(id, synced.id, NOTHING);
    }
    link.peer = synced.id;
    this.opts.links.heardLevel(id, levelSaid(synced));
    link.ack = link.ack.filter((m) => !body.ack.includes(m));
    link.refused = link.refused.filter((m) => !body.ack.includes(m));
    link.spaces = synced.spaces;
    link.operate = synced.operate === true;
    link.writes = synced.writes !== false;
    link.takesWorkers = synced.workers === true;
    link.saidAddress = synced.address;
    link.contacts =
      synced.contacts ??
      synced.spaces.map(({ id, name, description }) => ({ id, name, ...(description && { description }) }));
    // Only of the spaces there are, whatever ids have been said.
    link.seen = Object.fromEntries(synced.spaces.map((s) => [s.id, link.seen[s.id] ?? s.repliedAt ?? ""]));
    const answered = new Set<string>();
    for (const sent of link.sent) {
      const state = synced.states[sent.id];
      if (!state || sent.state === "answered") continue;
      sent.state = state;
      if (state === "answered" && sent.by.kind === "user" && sent.space !== undefined) answered.add(sent.space);
      if (state !== "failed") continue;
      sent.error = "it was removed there before the agent got it";
      await this.tellFailed(link, sent);
    }
    this.opts.workers?.heard(link, synced.made);
    const news = heardNews(link, synced, answered);
    if (JSON.stringify(link) !== before) this.opts.links.save();
    for (const one of news) this.opts.news?.(one, () => this.read(link, one.space.id));
    for (const message of synced.outbox) await this.collect(link, message);
    for (const sent of link.sent) {
      if (sent.state !== "waiting" || !this.due(sent.id)) continue;
      await this.push(link, sent);
      // push changes it.
      if ((sent.state as Sent["state"]) === "failed") await this.tellFailed(link, sent);
    }
  }

  private ours(link: LinkRecord): LinkContact[] {
    return this.opts.spaces
      .list()
      .filter((s) => this.opts.links.opens(link, s.id))
      .slice(0, LINK_LIMITS.spaces)
      .map(({ id, name }) => ({ id, name, ...this.opts.descriptions.field(id) }));
  }

  /** What still waited to go over a removed link is dropped, and its agents told. */
  private async dropped(link: LinkRecord) {
    this.forgetChats(link.id);
    for (const [key, held] of this.held) if (held.link === link.id) this.held.delete(key);
    this.asked.delete(link.id);
    const { sent: all, outbox } = link;
    for (const sent of all) if (sent.state === "waiting" || sent.state === "queued") await this.tellFailed(link, sent);
    for (const { from, id, start, remove } of outbox)
      if (!start && remove === undefined) await this.tell(from.space, `linked.failed.${id}`, link.name);
  }

  private forgetChats(id: string) {
    for (const key of this.chats.keys()) if (key.startsWith(`${id}/`)) this.chats.delete(key);
  }

  /** An agent whose message failed after it was told it was on its way is told so. */
  private async tellFailed(link: LinkRecord, { id, by, start, remove, error }: Sent) {
    const { workers } = this.opts;
    const asked = start && link.workers.find((w) => w.order === id);
    if (asked) return void workers?.failed(link, asked, error ?? "it wasn't delivered");
    if (remove !== undefined && by.kind === "agent")
      return void workers?.kept(link, by.space, id, remove, error ?? "it wasn't delivered");
    if (by.kind === "agent") await this.tell(by.space, `linked.failed.${id}`, link.name);
  }

  private async tell(space: string, entry: string, link: string) {
    const { spaceAgents, inbox, spaces } = this.opts;
    if (!spaces.has(space) || !spaceAgents.of(space) || inbox.get(entry)) return;
    const text = `Your message over the link "${link}" wasn't delivered, so no answer will come.`;
    await spaceAgents
      .post(space, { id: entry, from: null, kind: "linked", sender: "Meatspace", text })
      .catch((e) => console.error(`telling ${space} its message failed:`, (e as Error).message));
  }

  /** Whether a message for the space `target` can't be taken just now. */
  private blocked(link: string, id: string, target: string): boolean {
    return !this.opts.spaceAgents.of(target) || this.limit.full(link) || !this.due(id);
  }

  /** No more than can wait there, whatever that side offers. */
  private hold(id: string, link: string, target: string) {
    this.held.set(id, { link, target });
    const theirs = [...this.held].filter(([, h]) => h.link === link);
    for (const [old] of theirs.slice(0, -LINK_LIMITS.waiting)) this.held.delete(old);
  }

  /** The ids, as the other end knows them, of what's still held up. What no longer is gets offered again. */
  private holding(link: string): string[] {
    const ids: string[] = [];
    for (const [key, { link: from, target }] of this.held) {
      if (from !== link) continue;
      const id = key.slice(`linked.${link}.`.length);
      // One for a space since deleted is offered again, to be refused.
      if (this.opts.spaces.has(target) && this.blocked(link, key, target)) ids.push(id);
      else this.held.delete(key);
    }
    return ids;
  }

  private due(id: string): boolean {
    return (this.later.get(id) ?? 0) <= Date.now();
  }

  /**
   * Takes a message that waited there: to a space open to it, or an answer to one sent from here, which goes to the
   * space whose agent sent that. What can't be taken now is left there for the next time.
   */
  private async collect(link: LinkRecord, message: LinkWaiting) {
    const { spaces, inbox, spaceAgents, links } = this.opts;
    if (!("unknown" in message) && (message.start || message.remove !== undefined))
      return this.collectOrder(link, message);
    let refused = "unknown" in message;
    const id = `linked.${link.id}.${message.id}`;
    if (!("unknown" in message)) {
      const answered = link.sent.find((s) => s.id === message.replyTo);
      const { asker, about, arrived } = answerTo(link, message.replyTo, this.opts.tracker);
      const target = asker ?? (message.to && links.opens(link, message.to) ? message.to : undefined);
      const open = target !== undefined && spaces.has(target);
      // What was taken from it under the machine's name, before links had ids, isn't taken again.
      const before = link.way.kind === "client" ? inbox.get(`linked.${link.way.machine}.${message.id}`) : undefined;
      refused = !open && !link.taken.includes(message.id);
      if (!link.taken.includes(message.id) && open && !inbox.get(id) && !before) {
        // As for a chat-only machine's agent: it starts no agent. It waits until the space has one.
        if (this.blocked(link.id, id, target)) return this.hold(id, link.id, target);
        const origin = links.originOf(link.id, message.from.limited === false ? undefined : "limited");
        try {
          await spaceAgents.post(target, {
            id,
            from: null,
            kind: "linked",
            sender: `${message.from.name.slice(0, SENDER)} on ${link.name}`,
            replyTo: `linked:${link.id}:${message.from.space}`,
            answers: asker !== undefined,
            ...(about !== undefined && { request: about }),
            fromHost: origin,
            origin: { by: "agent", at: origin },
            text: message.text,
          });
          this.limit.allow(link.id);
          arrived();
        } catch (e) {
          console.error(`a message over the link ${link.name} to ${target}:`, (e as Error).message);
          // Refused stays refused; an agent that didn't start may next time.
          if (!(e instanceof ChainError)) {
            this.later.set(id, Date.now() + RETRY_MS);
            return this.hold(id, link.id, target);
          }
          refused = true;
        }
      }
      if (answered) answered.state = "answered";
    }
    if (!link.taken.includes(message.id)) link.taken = [...link.taken, message.id].slice(-TAKEN);
    if (!link.ack.includes(message.id)) link.ack.push(message.id);
    if (refused) link.refused.push(message.id);
    links.save();
  }

  /** The orders being carried out. */
  private readonly ordering = new Set<string>();

  /**
   * A worker the other side's agent asks for, or a space it made to delete, collected from it. What came of it goes
   * back with a later ask. A worker's folder can take long to make, so nothing else waits for that.
   */
  private async collectOrder(link: LinkRecord, order: LinkOutgoing) {
    const key = `${link.id}/${order.id}`;
    if (this.ordering.has(key)) return;
    this.ordering.add(key);
    const done = this.carryOut(link, order).finally(() => this.ordering.delete(key));
    if (order.start) void done.catch((e) => console.error(`what the link ${link.name} asked:`, e));
    else await done;
  }

  private async carryOut(link: LinkRecord, { id, from, text, start, remove }: LinkOutgoing) {
    const { workers, links } = this.opts;
    if (!link.taken.includes(id)) {
      try {
        if (!workers) throw new LinkedError("it needs a Meatspace update", 409);
        if (start) await workers.make(link, { id, from, brief: text, start });
        else await workers.remove(link, remove as string);
      } catch (e) {
        // Left there for the next time.
        if (e instanceof LinkedError && e.status === 429) return;
        if (!(e instanceof LinkedError)) console.error(`what the link ${link.name} asked:`, e);
        workers?.refuse(link, id, start?.under ?? (remove as string), (e as Error).message);
      }
      link.taken = [...link.taken, id].slice(-TAKEN);
    }
    if (!link.ack.includes(id)) link.ack.push(id);
    links.save();
  }

  private post<T>(channel: Channel, path: string, schema: z.ZodType<T>, body: unknown): Promise<T> {
    const init = {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      // Asking now and then is no reason to keep a machine that may sleep awake.
      passive: true,
    };
    return channel(`${LINK_PATH}${path}`, schema, init, ANSWER);
  }

  /** Asks for the worker, or has the space deleted. */
  private async order(link: LinkRecord, channel: Channel, sent: Sent, from: LinkMessage["from"]) {
    const { workers, links } = this.opts;
    const ask = { id: sent.id, asker: links.self };
    if (sent.start) {
      const name = from.kind === "agent" ? from.name : "";
      const body: LinkStartAsk = { ...ask, from: { name }, brief: sent.text, start: sent.start };
      const { space } = await this.post(channel, "/workers", LinkStarted, body);
      sent.state = "delivered";
      const asked = link.workers.find((w) => w.order === sent.id);
      if (asked) workers?.came(link, asked, { space });
      return;
    }
    const body = { ...ask, space: sent.remove };
    const { made } = await this.post(channel, "/workers/remove", LinkRemoved, body);
    // Before it's forgotten here: a task that was done there is done, not closed with its space.
    const asked = link.workers.find((w) => w.space === sent.remove);
    if (asked && made) workers?.came(link, asked, made);
    sent.state = "delivered";
    workers?.removed(link, sent.remove as string);
  }

  private wake(link: LinkRecord) {
    return link.way.kind === "client" ? this.opts.machines.wake(link.way.machine)?.catch(() => undefined) : undefined;
  }

  private space(link: LinkRecord, id: string): LinkedSpace {
    const space = link.spaces.find((s) => s.id === id);
    // Removed there, or what the other side lets this one see has changed: which of the two it does not say.
    if (!space) throw new LinkedError(`this space isn't open to you on ${link.name} any more`, 404);
    return space;
  }

  reachable(link: LinkRecord): boolean {
    return !!this.channel(link) && this.asked.get(link.id)?.reachable === true;
  }

  /** What the App is shown of the link's other end. */
  view(link: LinkRecord): Pick<LinkInfo, "spaces" | "waiting" | "operate" | "writes" | "cannotNotify" | "behind"> {
    const waiting = link.sent.filter((s) => s.state === "waiting").length + link.outbox.length;
    const spaces = link.spaces.map((s) => ({ ...s, unread: (s.repliedAt ?? "") > (link.seen[s.id] ?? "") }));
    // Known only once it has answered.
    const cannotNotify = this.reachable(link) && link.heard === undefined;
    const side = this.opts.links.live(link) && link.level !== undefined ? behind(link.level) : undefined;
    return {
      waiting,
      spaces,
      operate: link.operate,
      writes: link.writes,
      ...(cannotNotify && { cannotNotify }),
      ...(side && { behind: side }),
    };
  }

  /** A space's chat as it is now, leaving it unread: for a notification's words. */
  private async read(link: LinkRecord, id: string): Promise<LinkChat> {
    const channel = this.channel(link);
    if (!channel) throw new DisconnectedError(`${link.name} can't be reached`);
    return channel(`${LINK_PATH}/spaces/${id}/chat`, LinkChat, {}, ANSWER);
  }

  /** The chat of a space there, which the user now has seen, with what was sent that isn't in it yet. */
  async chat(linkId: string, id: string): Promise<LinkedSpaceChat> {
    const link = this.opts.links.must(linkId);
    const space = this.space(link, id);
    await this.wake(link);
    const key = `${linkId}/${id}`;
    let chat: LinkChat = { items: this.chats.get(key)?.items ?? [] };
    let error: string | undefined;
    const onItsWay = () =>
      link.sent.filter((s) => s.space === id && (s.state === "waiting" || s.state === "queued")).map((s) => s.id);
    // What got there while the chat was read may be in neither it nor what's pending, and what got there after the
    // other side was asked how it stands may be in both: read again until nothing did, a few times at most.
    for (let tries = 0; tries < 3; tries++) {
      const before = onItsWay();
      try {
        const channel = this.channel(link);
        if (!channel) throw new DisconnectedError(needsApproval(link) ?? `${link.name} can't be reached`);
        chat = await channel(`${LINK_PATH}/spaces/${id}/chat`, LinkChat, {}, ANSWER);
        this.chats.delete(key);
        this.chats.set(key, chat);
        const oldest = this.chats.keys().next().value;
        if (this.chats.size > CHATS_KEPT && oldest !== undefined) this.chats.delete(oldest);
        if (space.repliedAt && space.repliedAt !== link.seen[id]) {
          link.seen[id] = space.repliedAt;
          this.opts.links.save();
        }
        error = undefined;
      } catch (e) {
        error = (e as Error).message;
      }
      if (error) break;
      // Asked after the chat was read, so what's in it isn't still shown as on its way.
      if (link.sent.some((s) => s.space === id && s.state === "queued")) {
        await this.asked.get(linkId)?.busy;
        await this.sync(linkId);
      }
      const still = new Set(onItsWay());
      if (before.every((sent) => still.has(sent) || link.sent.some((s) => s.id === sent && s.state === "failed")))
        break;
    }
    // An agent's message isn't the user's, to be shown as theirs.
    const mine = link.sent.filter((s) => s.space === id && s.by.kind === "user");
    return {
      ...chat,
      space,
      reachable: this.reachable(link),
      ...(error && { error }),
      pending: mine
        .filter((s) => s.state === "waiting" || s.state === "queued" || s.state === "failed")
        .map(({ id, text, state, error }) => ({ id, text, state, ...(error && { error }) })),
    };
  }

  /** Forgets a message the user took back out of the queue there, so it doesn't count as one that didn't arrive. */
  withdrawn(linkId: string, entry: string) {
    const link = this.opts.links.must(linkId);
    link.sent = link.sent.filter((s) => !(s.by.kind === "user" && entry.endsWith(`.${s.id}`)));
    this.opts.links.save();
  }

  /** Drops a message of the user's that wasn't sent, once they've seen it. */
  dismiss(linkId: string, id: string) {
    const link = this.opts.links.must(linkId);
    link.sent = link.sent.filter((s) => !(s.id === id && s.state === "failed" && s.by.kind === "user"));
    this.opts.links.save();
  }

  /** Sends over the link; kept and tried again while it can't be reached. `call`: a tool call, which sends once. */
  async send(linkId: string, to: Target, text: string, by: Sender, call?: string, ordered: Ordered = {}) {
    const link = this.opts.links.must(linkId);
    const waits = needsApproval(link);
    if (waits) throw new LinkedError(waits, 409);
    if (!this.opts.links.live(link)) throw new LinkedError(`the link ${link.name} is off`, 409);
    if (by.kind === "user") this.space(link, "space" in to ? to.space : "");
    let sent = call === undefined ? undefined : link.sent.find((s) => s.call === call);
    if (!sent) {
      if (link.sent.filter((s) => s.state === "waiting").length >= SENT)
        throw new LinkedError(`too much is waiting for ${link.name} already`, 409);
      sent = {
        id: randomUUID(),
        ...ordered,
        ...to,
        text: text.slice(0, LINK_LIMITS.text),
        by,
        at: new Date().toISOString(),
        state: "waiting",
        ...(call && { call }),
      };
      // What still waits to go is never dropped; of the rest, the newest are kept.
      const done = link.sent.filter((s) => s.state !== "waiting").slice(-SENT);
      link.sent = [...link.sent.filter((s) => s.state === "waiting" || done.includes(s)), sent];
      // A worker's brief is answered by its reports, so it keeps where those go too.
      if (by.kind === "agent" && sent.remove === undefined) {
        const asker: [string, string] = [sent.id, by.space];
        link.askers = [...link.askers, asker].slice(-ANSWERABLE);
      }
      this.opts.links.save();
    }
    await this.wake(link);
    await this.push(link, sent);
    return { id: sent.id, state: sent.state, ...(sent.error && { error: sent.error }) };
  }

  private push(link: LinkRecord, sent: Sent): Promise<void> {
    const under = this.pushing.get(sent.id);
    if (under) return under;
    const channel = this.channel(link);
    // On hold, it waits: nothing of a copy's goes out.
    if (sent.state !== "waiting" || !channel || this.opts.onHold) return Promise.resolve();
    const { by } = sent;
    const message: LinkMessage = {
      id: sent.id,
      ...(sent.space !== undefined && { space: sent.space as LinkMessage["space"] }),
      ...(sent.replyTo !== undefined && { replyTo: sent.replyTo }),
      asker: this.opts.links.self,
      text: sent.text,
      from:
        by.kind === "user"
          ? { kind: "user" }
          : {
              kind: "agent",
              name: this.opts.spaces.has(by.space) ? this.opts.spaces.get(by.space).name : "A space since deleted",
              limited: by.limited,
            },
    };
    const delivering =
      sent.start || sent.remove !== undefined
        ? this.order(link, channel, sent, message.from)
        : this.post(channel, "/messages", LinkTaken, message).then(({ state }) => {
            // Answered before this side heard it got there: the next sync says so again, which is what alerts.
            sent.state = state === "answered" && by.kind === "user" ? "delivered" : state;
          });
    const pushing = delivering
      .then(
        () => {},
        (e) => {
          // It said no; anything else, "not so fast" among it, is that it couldn't be taken just now.
          if (e instanceof AnswerError && e.status >= 400 && e.status < 500 && e.status !== 429)
            Object.assign(sent, { state: "failed", error: e.message });
          else this.later.set(sent.id, Date.now() + RETRY_MS);
        },
      )
      .finally(() => {
        this.pushing.delete(sent.id);
        this.opts.links.save();
      });
    this.pushing.set(sent.id, pushing);
    return pushing;
  }
}
