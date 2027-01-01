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
import type { LinkRecord } from "./store";
import { answerTo, linkedEntry as entryId, type LinkedWorkers } from "./workers";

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
 * and messages to them. Every limit is enforced here, whatever the asker says.
 */
export class Served {
  private readonly taking = new Map<string, Promise<unknown>>();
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
    const { workers } = this.opts;
    workers?.heard(link, asked.made);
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
      operate: this.levelOf(link.id) === "full",
      writes: opensSpaces(this.levelOf(link.id)),
      ...(workers && { workers: workers.takes(link), made: workers.report(link) }),
      // What's asked about was taken once: with no entry left, it was taken out here before the agent got it.
      states: Object.fromEntries(asked.track.map((sent) => [sent, this.stateOf(id, sent)[0] ?? "failed"])),
    };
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
    const { name } = link;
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
    return origin?.link !== linkId;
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
