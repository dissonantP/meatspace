import { randomUUID } from "node:crypto";
import {
  LINK_LEVEL,
  LINK_LIMITS,
  LINK_PATH,
  type LinkApiCall,
  LinkChat,
  type LinkedSpace,
  type LinkedSpaceChat,
  type LinkInfo,
  type LinkMessage,
  LinkRemoved,
  type LinkStart,
  type LinkStartAsk,
  LinkStarted,
  type LinkSync,
  LinkSynced,
  LinkTaken,
} from "@meatspace/shared";
import type { z } from "zod";
import type { InboxStore } from "../chain/inbox";
import type { SpaceDescriptions } from "../chain/space-descriptions";
import { AnswerError, type AnswerLimits, DisconnectedError, type LinkRequest } from "../machines/link";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceStore } from "../spaces/store";
import { heardNews, type LinkNews } from "./heard";
import { behind, levelSaid } from "./level";
import { HOST_KEY, LinkedError, type Links, unapproved } from "./links";
import { callInit } from "./operate";
import type { LinkRecord, Sender, Sent } from "./store";
import type { LinkedWorkers } from "./workers";

/** How often a link is asked what's new, and one that didn't answer is tried again. */
const EVERY_MS = 3000;
const RETRY_MS = 30_000;
/** How many sent messages are remembered, for each link. */
const SENT = 100;
/** How many of agents' messages keep where their answers go: far more than the messages themselves are kept. */
const ANSWERABLE = 5000;
const CHATS_KEPT = 20;
/** A sync or a chat is some text from each of many spaces. */
export const ANSWER = { bytes: 8 * 1024 * 1024, ms: 15_000 };

export type { Sender };

/** What asks the other end of a link: its Meatspace's link routes, whichever way it's reached. */
export type Channel = <T>(path: string, schema: z.ZodType<T>, init?: LinkRequest, limits?: AnswerLimits) => Promise<T>;

export type OthersOptions = {
  /** Calls the other end of a link of its own, while it's connected. */
  peerFetch?: (id: string) => ((path: string, init: LinkRequest) => Promise<Response>) | undefined;
  links: Links;
  /** The connection of a link this side dials or the other does, while it's up. */
  peers: (link: string) => Channel | undefined;
  spaces: SpaceStore;
  spaceAgents: SpaceAgents;
  inbox: InboxStore;
  descriptions: SpaceDescriptions;
  /** Workers across links; left out by tests that don't use them. */
  workers?: LinkedWorkers;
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
 * The asking side of the links: the other ends' spaces and messages to them. What comes back is the other end's word: capped and cleaned as it's read
 * (shared/linked.ts), and trusted as far as the link says.
 */
export class Others {
  private readonly asked = new Map<string, { reachable: boolean; next: number; busy?: Promise<void> | undefined }>();
  private readonly pushing = new Map<string, Promise<void>>();
  /** Messages that couldn't be taken or given just now, and when to try each again. */
  private readonly later = new Map<string, number>();
  /** The last chat read of each space there that was opened, to show while it can't be reached. */
  private readonly chats = new Map<string, LinkChat>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: OthersOptions) {
    const drop = (link: LinkRecord) => void this.dropped(link).catch((e) => console.error("a link's removal:", e));
    opts.links.on("removed", drop);
    // Another Meatspace starts with nothing: what still waited for the one before goes as with a removed link.
    opts.links.on("approved", (link) => link.changed !== HOST_KEY && drop(link));
    opts.links.on("change", (id) => this.now(id));
  }

  start() {
    this.timer = setInterval(() => this.tick(), this.opts.everyMs ?? EVERY_MS);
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
    for (const [id, at] of this.later) if (at <= Date.now()) this.later.delete(id);
    for (const link of this.opts.links.all()) {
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
   * Calls the API of the other end of the link, for this one's user, who it lets operate it.
   */
  async call(id: string, call: LinkApiCall, signal?: AbortSignal): Promise<{ answer: Response; name: string }> {
    const link = this.opts.links.must(id);
    const { name } = link;
    if (!link.operate) throw new LinkedError(`${name} doesn't let you operate its spaces`, 403);
    const fetch = this.fetcher(link);
    const approval = needsApproval(link);
    // 503: the App asks again by itself for what didn't get there.
    if (!fetch) throw new LinkedError(approval ?? `${name} can't be reached`, approval ? 409 : 503);
    const { path, init } = callInit(call, signal);
    const answer = await fetch(path, init).catch((e) => {
      if (signal?.aborted) throw e;
      throw new LinkedError(`${name} can't be reached`, 503);
    });
    return { answer, name };
  }

  private fetcher(link: LinkRecord): ((path: string, init: LinkRequest) => Promise<Response>) | undefined {
    if (!this.opts.links.live(link)) return undefined;
    return this.opts.peerFetch?.(link.id);
  }

  /** Asks the other end of the link, while that can be done. */
  channel(link: LinkRecord): Channel | undefined {
    return this.opts.links.live(link) ? this.opts.peers(link.id) : undefined;
  }

  /** A sync that starts from how things are now, not one already under way. */
  async fresh(id: string): Promise<void> {
    await this.asked.get(id)?.busy;
    await this.sync(id);
  }

  /** Asks the other end of the link for what's new. One at a time for each. */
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
    // Another Meatspace than before waits for the user.
    if (link.peer !== undefined && link.peer !== synced.id) return void this.opts.links.pin(id, synced.id);
    link.peer = synced.id;
    this.opts.links.heardLevel(id, levelSaid(synced));
    link.spaces = synced.spaces;
    link.operate = synced.operate === true;
    link.writes = synced.writes !== false;
    link.takesWorkers = synced.workers === true;
    link.saidAddress = synced.address;
    link.contacts = synced.contacts;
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
    for (const sent of link.sent) {
      if (sent.state !== "waiting" || !this.due(sent.id)) continue;
      await this.push(link, sent);
      // push changes it.
      if ((sent.state as Sent["state"]) === "failed") await this.tellFailed(link, sent);
    }
  }

  /** What still waited to go over a removed link is dropped, and its agents told. */
  private async dropped(link: LinkRecord) {
    this.forgetChats(link.id);
    this.asked.delete(link.id);
    for (const sent of link.sent)
      if (sent.state === "waiting" || sent.state === "queued") await this.tellFailed(link, sent);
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

  private due(id: string): boolean {
    return (this.later.get(id) ?? 0) <= Date.now();
  }

  private post<T>(channel: Channel, path: string, schema: z.ZodType<T>, body: unknown): Promise<T> {
    const init = {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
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
    const waiting = link.sent.filter((s) => s.state === "waiting").length;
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
