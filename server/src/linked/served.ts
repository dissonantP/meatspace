import { randomUUID } from "node:crypto";
import {
  type ActivityEvent,
  type InboxEntry,
  LINK_LEVEL,
  LINK_LIMITS,
  type LinkApiCall,
  type LinkChat,
  type LinkChatItem,
  type LinkContact,
  type LinkedSpace,
  type LinkMade,
  type LinkMessage,
  type LinkOffer,
  type LinkRemoveAsk,
  type LinkSentState,
  type LinkStartAsk,
  type LinkSync,
  type LinkSynced,
  type MachineLevel,
  opensSpaces,
  type Space,
  type WaitingRequest,
  withoutMarkers,
} from "@meatspace/shared";
import type { z } from "zod";
import type { ActivityLog } from "../activity/log";
import type { AgentManager } from "../agents/manager";
import { isLinkedOrigin, RateLimit, readLinkOrigin } from "../agents/off-machine";
import { ChainError } from "../chain/chain";
import type { InboxStore } from "../chain/inbox";
import { originOfEntry, saidElsewhere } from "../chain/origin";
import type { SpaceDescriptions } from "../chain/space-descriptions";
import type { HandoverAsk } from "../handover/bundle";
import type { MachineLevels } from "../machines/levels";
import type { Tracker } from "../requests/tracker";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceStore } from "../spaces/store";
import { levelSaid } from "./level";
import { LinkedError, type Links } from "./links";
import type { Offering } from "./offering";
import { Operated, type OperatedOptions } from "./operated";
import type { LinkRecord, Waiting } from "./store";
import { answerTo, linkedEntry as entryId, type LinkedWorkers } from "./workers";

/** The most of what waits to be collected, and of the calls remembered so that none is sent twice. */
const MOST_WAITING = LINK_LIMITS.waiting;
/** How many of agents' messages keep where their answers go. */
const ANSWERABLE = 5000;
/** It asks every few seconds: silent for this long, it isn't collecting. */
const SILENT_MS = 2 * 60_000;

export type ServedOptions = {
  links: Links;
  spaces: SpaceStore;
  spaceAgents: SpaceAgents;
  agents: AgentManager;
  inbox: InboxStore;
  activity: ActivityLog;
  descriptions: SpaceDescriptions;
  levels: MachineLevels;
  /** This one's own items, for the links that are given some. */
  offering?: Pick<Offering, "offer" | "files">;
  /** This machine's Claude login without what renews it, for the links that are lent it. */
  lend?: () => Promise<{ login: unknown } | { not: string }>;
  /** This one's API, asked as its user by a link that may operate it (see operated.ts). */
  api?: (request: Request, link: string) => Response | Promise<Response>;
  /** See `OperatedOptions`. */
  around: OperatedOptions["around"];
  /** The tracker, for those links. */
  tracker?: Pick<Tracker, "requests">;
  /** Workers across links; left out by tests that don't use them. */
  workers?: LinkedWorkers;
  /** Handing spaces to the other end; left out by tests that don't use it. */
  handover?: (link: string, ask: HandoverAsk) => Promise<unknown>;
  terminals?: OperatedOptions["terminals"];
  /** The https address this Meatspace is reached at, if it has been. */
  address?: () => string | undefined;
};

/**
 * What this Meatspace gives the one at the other end of a link, by what the link gives: its spaces and their chats,
 * messages to them, and, where it can't ask (the Meatspace that added this one's machine), what agents here wrote for
 * it, which waits until it's collected. Every limit is enforced here, whatever the asker says.
 */
export class Served {
  private readonly taking = new Map<string, Promise<unknown>>();
  private readonly askedAt = new Map<string, number>();
  private readonly limit = new RateLimit(60);
  /** What's asked about what may be taken reads the whole Claude folder, or takes Claude's locks. */
  private readonly shareLimit = new RateLimit(120);

  private readonly operated: Operated | undefined;

  constructor(private readonly opts: ServedOptions) {
    const { links, inbox, api } = opts;
    this.operated =
      api &&
      new Operated({
        links,
        inbox,
        api,
        around: opts.around,
        requests: () => opts.tracker?.requests ?? [],
        ...(opts.terminals && { terminals: opts.terminals }),
        full: (link) => this.levelOf(link) === "full",
        agentOf: (space) => opts.spaceAgents.of(space)?.id,
        another: (link, entry) => this.fromAnotherLink(link, entry),
        anotherTurn: (link, space) => this.anotherTurn(link, space),
      });
    opts.levels.onChange(() => this.operated?.levelsChanged());
    const asked = opts.links.asked();
    // Whoever asked before a restart still has this one's turn to ask.
    if (asked?.peer !== undefined) this.askedAt.set(asked.id, Date.now());
    opts.agents.on((e) => {
      if (e.type !== "turn_end" || !opts.agents.lastMessage(e.id)) return;
      const space = opts.agents.get(e.id)?.spaceId;
      if (!space) return;
      opts.links.repliedAt[space] = new Date().toISOString();
      opts.links.save();
    });
  }

  /** How far the link's words count, which its machine being isolated here ends too. */
  private levelOf(id: string): MachineLevel {
    return this.opts.levels.ofOrigin(this.opts.links.originOf(id));
  }

  /** What the other end asks of spaces offered to it: only ever what this one's user granted that link. */
  async handover(link: string, ask: HandoverAsk): Promise<unknown> {
    this.open(link);
    if (!this.opts.handover) throw new LinkedError("nothing is offered to you", 403);
    return this.opts.handover(link, ask);
  }

  /** A call of this one's API by the user at the other end. */
  operate(link: string, call: LinkApiCall, gone?: AbortSignal): Promise<Response> {
    if (!this.operated) throw new LinkedError("nothing here can be operated", 403);
    return this.operated.call(link, call, gone);
  }

  /** Whether the other end of a link that can't be asked has asked for what waits lately. */
  collecting(link: string, within = SILENT_MS): boolean {
    return Date.now() - (this.askedAt.get(link) ?? 0) < within;
  }

  /** The link of the Meatspace that added this one's machine, made when it first asks; one at a time. */
  askedBy(asker: string): LinkRecord {
    const { links } = this.opts;
    const link =
      links.asked() ??
      links.add({
        name: freeName(links, "Linked Meatspace"),
        way: { kind: "asked" },
      });
    if (link.peer !== undefined && link.peer !== asker) {
      if (this.collecting(link.id)) throw new LinkedError("another Meatspace is linked to this one", 409);
      // Another one than before: what was shared by that one, and written for it, isn't this one's.
      links.replaced(link.id, asker);
    }
    if (link.peer === undefined) {
      link.peer = asker;
      links.save();
    }
    return link;
  }

  private open(id: string): LinkRecord {
    const link = this.opts.links.must(id);
    if (!this.opts.links.live(link)) throw new LinkedError("this link is off there", 403);
    return link;
  }

  private sharing(linkId: string): LinkRecord {
    const link = this.open(linkId);
    if (!this.shareLimit.allow(link.id)) throw new LinkedError("too much at once: try a little later", 429);
    return link;
  }

  offer(linkId: string): LinkOffer {
    const { gives } = this.sharing(linkId);
    const items = gives.items.length ? (this.opts.offering?.offer(gives.items) ?? []) : [];
    return { items, account: gives.account && !!this.opts.lend };
  }

  item(linkId: string, id: string) {
    const files = this.sharing(linkId).gives.items.includes(id) ? this.opts.offering?.files(id) : undefined;
    if (!files) throw new LinkedError("that isn't offered to you", 403);
    return { files };
  }

  async login(linkId: string) {
    const { lend } = this.opts;
    if (!this.sharing(linkId).gives.account || !lend) throw new LinkedError("the login there isn't lent to you", 403);
    return lend();
  }

  /** The spaces here that the agents at the other end can message. */
  private contactsFor(link: LinkRecord): LinkContact[] {
    return this.opts.spaces
      .list()
      .filter((s) => this.opts.links.opens(link, s.id))
      .slice(0, LINK_LIMITS.spaces)
      .map(({ id, name }) => ({ id, name, ...this.opts.descriptions.field(id) }));
  }

  sync(id: string, asked: z.output<typeof LinkSync>): LinkSynced {
    const link = this.open(id);
    this.askedAt.set(id, Date.now());
    const collects = link.way.kind === "asked";
    const acked = new Set(asked.ack);
    const { workers } = this.opts;
    if (collects) link.takesWorkers = asked.workers === true;
    workers?.heard(link, asked.made);
    for (const m of link.outbox) this.answeredOrder(link, m, asked);
    const outbox = link.outbox.filter((m) => !acked.has(m.id));
    // Only one that's collected from is told what its agents may message by what it asks.
    const contacts = collects ? asked.contacts : link.contacts;
    const changed = outbox.length !== link.outbox.length || JSON.stringify(contacts) !== JSON.stringify(link.contacts);
    link.outbox = outbox;
    link.contacts = contacts;
    if (changed) this.opts.links.save();
    this.opts.links.heardLevel(id, levelSaid(asked));
    const shown = this.opts.spaces
      .list()
      .filter((s) => this.opts.links.shows(link, s.id))
      .slice(0, LINK_LIMITS.spaces);
    return {
      id: this.opts.links.self,
      level: LINK_LEVEL,
      spaces: shown.map((s) => this.shown(s)),
      alerts: Object.fromEntries(shown.map((s) => [s.id, this.opts.links.happenedIn(s.id)])),
      contacts: this.contactsFor(link),
      // Where its Sites are, for who may open them; null: never reached over https.
      ...(this.levelOf(link.id) === "full" && this.opts.address && { address: this.opts.address() ?? null }),
      // A release from before looks here for whether to operate.
      operate: this.levelOf(link.id) === "full",
      writes: opensSpaces(this.levelOf(link.id)),
      outbox: outbox
        .filter((m) => !asked.holding.includes(m.id))
        .slice(0, LINK_LIMITS.collect)
        .map(({ call: _, ...m }) => m),
      ...(workers && { workers: workers.takes(link), made: workers.report(link) }),
      // What's asked about was taken once: with no entry left, it was taken out here before the agent got it.
      states: Object.fromEntries(asked.track.map((sent) => [sent, this.stateOf(id, sent)[0] ?? "failed"])),
    };
  }

  /** What the other side said of one that waited for it: an ack, or that it won't take it. */
  private answeredOrder(link: LinkRecord, m: Waiting, { ack, refused, made }: z.output<typeof LinkSync>) {
    if (m.start) {
      const asked = link.workers.find((w) => w.order === m.id);
      // A release from before refuses it, and says nothing of it.
      if (asked && refused.includes(m.id) && !made?.[m.id])
        this.opts.workers?.failed(link, asked, "it needs a Meatspace update");
    } else if (m.remove !== undefined) {
      if (!ack.includes(m.id)) return;
      const error = made?.[m.id]?.error ?? (refused.includes(m.id) ? "it needs a Meatspace update" : undefined);
      if (error) this.opts.workers?.kept(link, m.from.space, m.id, m.remove, error);
      else this.opts.workers?.removed(link, m.remove);
    } else if (refused.includes(m.id)) this.tellRefused(m);
  }

  /** An agent here was told its message waits to be collected: it's told that it won't be. */
  private tellRefused({ id, from }: Waiting) {
    const { spaceAgents, inbox } = this.opts;
    const entry = `linked.refused.${id}`;
    if (!spaceAgents.of(from.space) || inbox.get(entry)) return;
    const text = "Your message to another Meatspace wasn't taken there: it isn't open to it any more.";
    void spaceAgents
      .post(from.space, { id: entry, from: null, kind: "linked", sender: "Meatspace", text })
      .catch((e) => console.error(`telling ${from.space} its message was refused:`, (e as Error).message));
  }

  private shown({ id, parentId, name, settings }: Space): LinkedSpace {
    const repliedAt = this.opts.links.repliedAt[id];
    return {
      id,
      ...(parentId && { parentId }),
      name,
      ...this.opts.descriptions.field(id),
      state: this.opts.spaceAgents.stateOf(id).state,
      needsYou: settings.needsYou ?? false,
      ...(repliedAt && { repliedAt }),
    };
  }

  private kept(link: string, id: string): InboxEntry | undefined {
    const { inbox } = this.opts;
    const before = inbox.get(`linked.${id}`);
    return inbox.get(entryId(link, id)) ?? (before?.kind === "linked" || before?.kind === "user" ? before : undefined);
  }

  /** How a message from there stands; nothing if it isn't known. */
  private stateOf(link: string, id: string): LinkSentState[] {
    const entry = this.kept(link, id);
    if (!entry) return [];
    if (!entry.deliveredAt) return ["queued"];
    const space = this.opts.agents.get(entry.to)?.spaceId;
    const replied = space === undefined ? undefined : this.opts.links.repliedAt[space];
    return [replied && replied > entry.deliveredAt ? "answered" : "delivered"];
  }

  private forWorkers(linkId: string, asker: string | undefined): { link: LinkRecord; workers: LinkedWorkers } {
    const link = this.open(linkId);
    if (asker !== undefined && link.peer !== undefined && asker !== link.peer)
      throw new LinkedError("another Meatspace is linked to this one", 409);
    if (!this.opts.workers) throw new LinkedError("no workers are started here", 403);
    return { link, workers: this.opts.workers };
  }

  /** Starts a worker in this one's tree for an agent at the other end; its space's id. */
  start(linkId: string, { asker, ...order }: z.output<typeof LinkStartAsk>): Promise<string> {
    const { link, workers } = this.forWorkers(linkId, asker);
    return workers.make(link, order);
  }

  /** Deletes a space made for this link. */
  removeSpace(linkId: string, { asker, space }: z.output<typeof LinkRemoveAsk>): Promise<LinkMade | undefined> {
    const { link, workers } = this.forWorkers(linkId, asker);
    return workers.remove(link, space);
  }

  /** Puts a message from the other end in the space's agent's inbox, once however often it comes. */
  async take(linkId: string, message: LinkMessage): Promise<LinkSentState> {
    const link = this.open(linkId);
    if (message.asker !== undefined && link.peer !== undefined && message.asker !== link.peer)
      throw new LinkedError("another Meatspace is linked to this one", 409);
    const key = entryId(linkId, message.id);
    const before = this.taking.get(key);
    if (before) await before.catch(() => undefined);
    if (!this.kept(linkId, message.id)) {
      const taking = this.post(link, message);
      this.taking.set(key, taking);
      await taking.finally(() => this.taking.delete(key));
    }
    return this.stateOf(linkId, message.id)[0] ?? "queued";
  }

  private async post(link: LinkRecord, message: LinkMessage): Promise<InboxEntry> {
    const { id, text, from } = message;
    const { spaces, spaceAgents, links, levels } = this.opts;
    const entry = entryId(link.id, id);
    const person = from.kind === "user";
    const limited = from.kind === "agent" && from.limited;
    const origin = links.originOf(link.id, limited ? "limited" : undefined);
    const level = levels.ofOrigin(origin);
    if (person && !opensSpaces(level)) throw new LinkedError("the user there hasn't let you write to its spaces", 403);
    if (level === "isolated") throw new LinkedError("nothing from your agents is taken there", 403);
    if (!this.limit.allow(link.id)) throw new LinkedError("too much at once: it's taken a little later", 429);
    // With full access a person there is as good as this one's user; with less, never taken for them.
    if (person && level === "full") {
      const at = links.originOf(link.id, "user");
      const target = this.shownTarget(link, message.space);
      return spaceAgents.post(target, {
        id: entry,
        from: null,
        kind: "user",
        text,
        wrote: text,
        fromHost: at,
        origin: { by: "user", at },
      });
    }
    const { asker, about, arrived } = answerTo(link, message.replyTo, this.opts.tracker);
    const answers = asker !== undefined && spaces.has(asker);
    const target = answers ? asker : this.must(message.space);
    if (!answers) {
      if (level === "replies-only") throw new LinkedError("your agents can only answer there", 403);
      if (!links.opens(link, target)) throw new LinkedError("that space isn't open to you", 403);
    }
    // As here: an agent's message starts no agent there may be no leave to start.
    if (spaces.has(target) && !spaceAgents.of(target))
      throw new ChainError("that space has no agent yet: only the user can start it");
    const name = link.way.kind === "asked" ? "linked Meatspace" : link.name;
    const posted = await spaceAgents.post(target, {
      id: entry,
      from: null,
      kind: "linked",
      text,
      sender: from.kind === "agent" ? `${from.name} (${name})` : name,
      // A person there reads the answer in the chat: there's nothing to send it to.
      ...(person ? { person } : { replyTo: `reply:${link.id}:${id}` }),
      answers,
      ...(about !== undefined && { request: about }),
      fromHost: origin,
      origin: { by: "agent", at: origin },
    });
    arrived();
    links.save();
    return posted;
  }

  private shownTarget(link: LinkRecord, space: string | undefined): string {
    const target = this.must(space);
    if (!this.opts.links.shows(link, target)) throw new LinkedError("that space isn't open to you", 403);
    return target;
  }

  private must(space: string | undefined): string {
    if (space === undefined) throw new LinkedError("the message it answers isn't known there", 404);
    return space;
  }

  /**
   * Queues what the agent of the space `from` writes for a link that collects: to a space open to it there, or in
   * answer to a message from there. It waits until it's collected. `call`: the tool call, which sends it once.
   */
  queue(
    from: string,
    linkId: string,
    to: { space: string } | { replyTo: string },
    text: string,
    call?: string,
    limited = true,
    ordered: Pick<Waiting, "start" | "remove"> & { id?: string } = {},
  ): string {
    const link = this.open(linkId);
    const before = link.calls.find(([c]) => c === call)?.[1];
    if (before) return before;
    if ("space" in to && !link.contacts.some((c) => c.id === to.space))
      throw new ChainError(`no space ${to.space} open to you there: list_spaces has those there are`);
    if ("replyTo" in to && this.kept(linkId, to.replyTo)?.kind !== "linked")
      throw new ChainError(`there's no message ${to.replyTo} to answer`);
    if (link.outbox.length >= MOST_WAITING)
      throw new ChainError("too much is waiting for the linked Meatspace already");
    const id = ordered.id ?? randomUUID();
    link.outbox.push({
      ...ordered,
      id,
      ...("space" in to ? { to: to.space as Waiting["to"] } : { replyTo: to.replyTo }),
      from: {
        space: from as Waiting["from"]["space"],
        name: this.opts.spaces.get(from).name.slice(0, LINK_LIMITS.name),
        limited,
      },
      text: text.slice(0, LINK_LIMITS.text),
      ...(call && { call }),
    });
    if (call) link.calls = [...link.calls, [call, id] as [string, string]].slice(-MOST_WAITING);
    // Where its answer goes, whatever this link lets the other side's agents start.
    if (ordered.remove === undefined) link.askers = [...link.askers, [id, from] as [string, string]].slice(-ANSWERABLE);
    this.opts.links.save();
    return id;
  }

  /** The chat of the space's agent, the newest of it, for the user at the other end. */
  chat(linkId: string, spaceId: string): LinkChat {
    if (!this.opts.links.shows(this.open(linkId), spaceId))
      throw new LinkedError("the user there hasn't let you see this space", 403);
    this.opts.spaces.get(spaceId);
    const agent = this.opts.spaceAgents.of(spaceId);
    // All of it, as newest() keeps the last that are shown, whatever came between them.
    const events = agent ? this.opts.activity.read(agent.id, 0, Number.MAX_SAFE_INTEGER).events : [];
    const said = events.filter(
      (e) => e.type === "prompt" || e.type === "error" || (e.type === "message" && e.role === "agent"),
    );
    // Only those that can be shown are read further.
    // From the prompt that began the oldest turn shown, so it's known whose each turn is.
    let from = Math.max(0, said.length - LINK_LIMITS.items);
    while (from > 0 && said[from]?.type !== "prompt") from--;
    const items = this.shownItems(linkId, said.slice(from));
    // What a turn of another link's asks isn't this one's to see either.
    const waiting = this.anotherTurn(linkId, spaceId, said)
      ? undefined
      : this.opts.spaceAgents.stateOf(spaceId).waiting;
    return { items: newest(items), ...(waiting && { waiting: asked(waiting).slice(0, LINK_LIMITS.description) }) };
  }

  /** Whether the turn the space's agent is on, or ended with, was begun by another link's words. */
  private anotherTurn(linkId: string, spaceId: string, events?: ActivityEvent[]): boolean {
    const agent = this.opts.spaceAgents.of(spaceId);
    if (!agent) return false;
    const read = events ?? this.opts.activity.read(agent.id, 0, Number.MAX_SAFE_INTEGER).events;
    const last = read.findLast((e) => e.type === "prompt");
    const entry = last?.entry ? this.opts.inbox.get(last.entry) : undefined;
    return !!entry && this.fromAnotherLink(linkId, entry);
  }

  /** A turn that another link's words began isn't passed on: neither they nor what the agent said to them. */
  private shownItems(linkId: string, events: ActivityEvent[]): LinkChatItem[] {
    let another = false;
    // One note for turns that follow one another.
    let noted = false;
    return events.flatMap((e): LinkChatItem[] => {
      const at = e.ts;
      if (e.type === "prompt") {
        const entry = e.entry ? this.opts.inbox.get(e.entry) : undefined;
        another = !!entry && this.fromAnotherLink(linkId, entry);
        const said = noted;
        noted = another;
        if (!another) return [{ at, ...this.prompted(e) }];
        return said ? [] : [{ at, kind: "note", text: "A turn with another Meatspace" }];
      }
      if (another) return [];
      if (e.type === "message" && e.role === "agent") {
        const text = withoutMarkers(e.text);
        return text ? [{ at, kind: "agent", text }] : [];
      }
      return e.type === "error" ? [{ at, kind: "note", text: e.message }] : [];
    });
  }

  /** Whether the entry holds what came over a link other than `link`. */
  private fromAnotherLink(linkId: string, entry: InboxEntry): boolean {
    // A schedule that another link's user wrote, while there is that link.
    if (entry.link !== undefined && entry.link !== linkId && this.opts.links.get(entry.link)) return true;
    const at = saidElsewhere(entry);
    if (!at || !isLinkedOrigin(at)) return false;
    const origin = readLinkOrigin(at);
    const link = this.opts.links.get(linkId);
    if (!origin) return true;
    if ("link" in origin) return origin.link !== linkId;
    if ("machine" in origin) return !(link?.way.kind === "client" && link.way.machine === origin.machine);
    return link?.way.kind !== "asked";
  }

  private prompted(e: { entry?: string | undefined; text: string; wrote?: string | undefined; byAgent?: boolean }) {
    const entry = e.entry ? this.opts.inbox.get(e.entry) : undefined;
    if (!entry) {
      // Only what the user wrote goes as theirs: Meatspace and agents prompt it too.
      if (e.wrote !== undefined) return { kind: "you" as const, text: e.wrote };
      return { kind: "from" as const, from: e.byAgent ? "Agent" : "Meatspace", text: e.text };
    }
    if (originOfEntry(entry).by === "user") return { kind: "you" as const, text: entry.wrote ?? entry.text };
    return { kind: "from" as const, from: this.senderOf(entry), text: entry.text };
  }

  private senderOf({ sender, fromSpace, taskName, kind }: InboxEntry): string {
    const space = fromSpace && this.opts.spaces.has(fromSpace) ? this.opts.spaces.get(fromSpace).name : undefined;
    return (sender ?? space ?? taskName ?? kind).slice(0, LINK_LIMITS.name);
  }
}

export const freeName = (links: Links, name: string) => {
  const taken = new Set(links.all().map((l) => l.name));
  for (let i = 1; ; i++) {
    const free = i === 1 ? name : `${name} ${i}`;
    if (!taken.has(free)) return free;
  }
};

const asked = (waiting: WaitingRequest) =>
  waiting.kind === "question" ? waiting.message : (waiting.toolCall.title ?? "a permission");

/** The last items that fit, each cut to what one may be. */
function newest(items: LinkChatItem[]): LinkChatItem[] {
  const fit: LinkChatItem[] = [];
  let size = 0;
  for (const item of items.slice(-LINK_LIMITS.items).reverse()) {
    const text = item.text.slice(0, LINK_LIMITS.text);
    size += text.length;
    if (size > LINK_LIMITS.chat) break;
    fit.push({ ...item, text });
  }
  return fit.reverse();
}
