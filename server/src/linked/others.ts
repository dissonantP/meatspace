import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  LINK_LIMITS,
  LINK_PATH,
  LinkChat,
  type LinkContact,
  type LinkedMachine,
  LinkedSpace,
  type LinkedSpaceChat,
  type LinkMessage,
  type LinkOutgoing,
  LinkSentState,
  type LinkSync,
  LinkSynced,
  LinkTaken,
} from "@meatspace/shared";
import { z } from "zod";
import { linkedOrigin, RateLimit } from "../agents/off-machine";
import { ChainError } from "../chain/chain";
import type { InboxStore } from "../chain/inbox";
import type { SpaceDescriptions } from "../chain/space-descriptions";
import { AnswerError } from "../machines/link";
import type { Machines } from "../machines/machines";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceStore } from "../spaces/store";
import { stored } from "./store";

/** How often a linked Meatspace is asked what's new, and one that didn't answer is tried again. */
const EVERY_MS = 3000;
const RETRY_MS = 30_000;
/** How many sent messages and collected ones are remembered, for each machine. */
const SENT = 100;
/** How many of agents' messages keep where their answers go: far more than the messages themselves are kept. */
const ANSWERABLE = 5000;
const TAKEN = 500;
const CHATS_KEPT = 20;
/** How much of the name the other side gives an agent is shown. */
const SENDER = 60;
/** A sync or a chat is some text from each of many spaces. */
const ANSWER = { bytes: 8 * 1024 * 1024, ms: 15_000 };

const Sender = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }),
  /** An agent: of which of this Meatspace's spaces, and whether it may do less than one on this machine. */
  z.object({ kind: z.literal("agent"), space: z.string(), limited: z.boolean() }),
]);
export type Sender = z.infer<typeof Sender>;

const Sent = z.object({
  id: z.string(),
  /** The space there it went to. */
  space: z.string(),
  text: z.string(),
  by: Sender,
  at: z.string(),
  call: z.string().optional(),
  state: LinkSentState,
  error: z.string().optional(),
});
type Sent = z.infer<typeof Sent>;

const Peer = z.object({
  /** Which Meatspace is on the machine, once it has answered. */
  id: z.string().optional(),
  /** The spaces here that its agents can message. */
  shared: z.array(z.string()),
  spaces: z.array(LinkedSpace),
  /** For each of its spaces, the reply the user last saw, by when it was finished. */
  seen: z.record(z.string(), z.string()),
  sent: z.array(Sent),
  /** For agents' messages, which space's: the id of each, and where its answers go. */
  askers: z.array(z.tuple([z.string(), z.string()])),
  /** What was collected from it, so it's taken once. `ack`: what it has yet to be told of. */
  taken: z.array(z.string()),
  ack: z.array(z.string()),
  /** Of `ack`, what wasn't delivered. */
  refused: z.array(z.string()).default([]),
});
type Peer = z.infer<typeof Peer>;
const State = z.object({ machines: z.record(z.string(), Peer) });

const nothingYet = (): Peer => ({
  shared: [],
  spaces: [],
  seen: {},
  sent: [],
  askers: [],
  taken: [],
  ack: [],
  refused: [],
});

export class LinkedError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

export type OthersOptions = {
  dataDir: string;
  machines: Pick<Machines, "ask" | "connected" | "has" | "wake" | "list" | "on">;
  spaces: SpaceStore;
  spaceAgents: SpaceAgents;
  inbox: InboxStore;
  descriptions: SpaceDescriptions;
  /** This Meatspace's own id, so it isn't taken for another. */
  own: string;
  everyMs?: number;
  /** Started on hold, as a copy of this Meatspace may be: it asks nothing, or it would take what's this one's. */
  onHold?: boolean;
};

/**
 * The Meatspaces on the machines this one has added: their spaces, messages to them, and what their agents wrote to
 * the spaces shared with them. Only this side asks, over the connection to the machine's client, and what comes back
 * is that machine's word: capped and cleaned as it's read (shared/linked.ts), and never trusted more than chat-only.
 */
export class Others {
  private readonly store: ReturnType<typeof stored<z.output<typeof State>>>;
  private readonly asked = new Map<string, { reachable: boolean; next: number; busy?: Promise<void> | undefined }>();
  private readonly pushing = new Map<string, Promise<void>>();
  private readonly limit = new RateLimit(60);
  /** Messages that couldn't be taken or given just now, and when to try each again. */
  private readonly later = new Map<string, number>();
  /** The last chat read of each space there that was opened, to show while it can't be reached. */
  private readonly chats = new Map<string, LinkChat>();
  /** What waits there that can't be taken yet: for which machine, and for which space here. */
  private readonly held = new Map<string, { name: string; target: string }>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: OthersOptions) {
    this.store = stored(join(opts.dataDir, "linked.json"), State, () => ({ machines: {} }));
  }

  /** Once the machines there are have been set, as those that aren't are forgotten. */
  start() {
    const every = this.opts.everyMs ?? EVERY_MS;
    this.opts.machines.on("change", (name) => {
      const asked = this.asked.get(name);
      if (asked) asked.next = 0;
    });
    this.timer = setInterval(() => this.tick(), every);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  private tick() {
    const { machines } = this.opts;
    for (const [id, at] of this.later) if (at <= Date.now()) this.later.delete(id);
    for (const name of Object.keys(this.store.value.machines)) if (!machines.has(name)) this.forget(name);
    for (const { name, connected } of machines.list()) {
      const asked = this.asked.get(name);
      if (!connected) {
        if (asked) asked.reachable = false;
      } else if (!asked || Date.now() >= asked.next) void this.sync(name);
    }
  }

  private forget(name: string) {
    delete this.store.value.machines[name];
    this.forgetChats(name);
    for (const [key, held] of this.held) if (held.name === name) this.held.delete(key);
    this.asked.delete(name);
    this.store.save();
  }

  private forgetChats(name: string) {
    for (const key of this.chats.keys()) if (key.startsWith(`${name}/`)) this.chats.delete(key);
  }

  /** Asks the machine's Meatspace for what's new, and takes what waits there. One at a time for each. */
  sync(name: string): Promise<void> {
    if (this.opts.onHold) return Promise.resolve();
    const asked = this.asked.get(name) ?? { reachable: false, next: 0 };
    this.asked.set(name, asked);
    asked.busy ??= this.ask(name)
      .then(
        () => {
          asked.reachable = true;
          asked.next = 0;
        },
        (e) => {
          // No client that can, or no Meatspace there: most machines.
          if (!(e instanceof AnswerError) && asked.reachable) console.error(`the Meatspace on ${name}:`, e);
          asked.reachable = false;
          asked.next = Date.now() + RETRY_MS;
        },
      )
      .finally(() => {
        asked.busy = undefined;
      });
    return asked.busy;
  }

  private async ask(name: string) {
    const known = this.store.value.machines[name];
    const peer = known ?? nothingYet();
    const body: LinkSync = {
      id: this.opts.own,
      contacts: this.contacts(peer),
      ack: peer.ack.slice(0, 100),
      refused: peer.refused.slice(0, 100),
      holding: this.holding(name),
      track: peer.sent
        .filter((s) => ["queued", "delivered"].includes(s.state))
        .slice(-100)
        .map((s) => s.id),
    };
    const synced = await this.post(name, "/sync", LinkSynced, body);
    if (synced.id === this.opts.own || !this.opts.machines.has(name)) return;
    const before = JSON.stringify(this.store.value.machines[name]);
    let now = this.store.value.machines[name] ?? peer;
    // Another Meatspace than before: what was shared with that one, and sent to it, isn't this one's.
    if (now.id !== undefined && now.id !== synced.id) {
      this.forgetChats(name);
      now = nothingYet();
    }
    this.store.value.machines[name] = now;
    now.id = synced.id;
    now.ack = now.ack.filter((id) => !body.ack.includes(id));
    now.refused = now.refused.filter((id) => !body.ack.includes(id));
    now.spaces = synced.spaces;
    // Only of the spaces there are, whatever ids have been said.
    now.seen = Object.fromEntries(synced.spaces.map((s) => [s.id, now.seen[s.id] ?? s.repliedAt ?? ""]));
    for (const sent of now.sent) {
      const state = synced.states[sent.id];
      if (!state || sent.state === "answered") continue;
      sent.state = state;
      if (state !== "failed") continue;
      sent.error = "it was removed there before the agent got it";
      await this.tellFailed(name, sent);
    }
    if (JSON.stringify(now) !== before) this.store.save();
    for (const message of synced.outbox) await this.collect(name, now, message);
    for (const sent of now.sent) {
      if (sent.state !== "waiting" || !this.due(sent.id)) continue;
      await this.push(name, sent);
      // push changes it.
      if ((sent.state as Sent["state"]) === "failed") await this.tellFailed(name, sent);
    }
  }

  /** An agent whose message failed after it was told it was on its way is told so. */
  private async tellFailed(name: string, { id, by, space }: Sent) {
    const { spaceAgents, inbox } = this.opts;
    const entry = `linked.failed.${id}`;
    if (by.kind !== "agent" || !spaceAgents.of(by.space) || inbox.get(entry)) return;
    const text = `Your message to linked:${name}:${space} wasn't delivered, so no answer will come.`;
    await spaceAgents
      .post(by.space, { id: entry, from: null, kind: "linked", sender: "Meatspace", text })
      .catch((e) => console.error(`telling ${by.space} its message failed:`, (e as Error).message));
  }

  /** Whether a message for the space `target` can't be taken just now. */
  private blocked(name: string, id: string, target: string): boolean {
    return !this.opts.spaceAgents.of(target) || this.limit.full(name) || !this.due(id);
  }

  /** No more than can wait there, whatever that side offers. */
  private hold(id: string, name: string, target: string) {
    this.held.set(id, { name, target });
    const theirs = [...this.held].filter(([, h]) => h.name === name);
    for (const [old] of theirs.slice(0, -LINK_LIMITS.waiting)) this.held.delete(old);
  }

  /** The ids, as the machine knows them, of what's still held up. What no longer is gets offered again. */
  private holding(name: string): string[] {
    const ids: string[] = [];
    for (const [key, { name: from, target }] of this.held) {
      if (from !== name) continue;
      const id = key.slice(`linked.${name}.`.length);
      // One for a space since deleted is offered again, to be refused.
      if (this.opts.spaces.has(target) && this.blocked(name, key, target)) ids.push(id);
      else this.held.delete(key);
    }
    return ids;
  }

  private due(id: string): boolean {
    return (this.later.get(id) ?? 0) <= Date.now();
  }

  private contacts(peer: Peer): LinkContact[] {
    return peer.shared
      .filter((id) => this.opts.spaces.has(id))
      .map((id) => ({ id, name: this.opts.spaces.get(id).name, ...this.opts.descriptions.field(id) }));
  }

  /**
   * Takes a message that waited there: to a space shared with it, or an answer to one sent from here, which goes to
   * the space whose agent sent that. What can't be taken now is left there for the next time.
   */
  private async collect(name: string, peer: Peer, message: LinkOutgoing) {
    const { spaces, inbox, spaceAgents } = this.opts;
    const answered = peer.sent.find((s) => s.id === message.replyTo);
    const asker = peer.askers.find(([sent]) => sent === message.replyTo)?.[1];
    const target = asker ?? peer.shared.find((id) => message.to === id);
    const id = `linked.${name}.${message.id}`;
    const open = target !== undefined && spaces.has(target);
    let refused = !open && !peer.taken.includes(message.id);
    if (!peer.taken.includes(message.id) && open && !inbox.get(id)) {
      // As for a chat-only machine's agent: it starts no agent. It waits until the space has one.
      if (this.blocked(name, id, target)) return this.hold(id, name, target);
      try {
        await spaceAgents.post(target, {
          id,
          from: null,
          kind: "linked",
          sender: `${message.from.name.slice(0, SENDER)} on ${name}`,
          replyTo: `linked:${name}:${message.from.space}`,
          fromHost: linkedOrigin(name),
          text: message.text,
        });
        this.limit.allow(name);
      } catch (e) {
        console.error(`a message from the Meatspace on ${name} to ${target}:`, (e as Error).message);
        // Refused stays refused; an agent that didn't start may next time.
        if (!(e instanceof ChainError)) {
          this.later.set(id, Date.now() + RETRY_MS);
          return this.hold(id, name, target);
        }
        refused = true;
      }
    }
    if (answered) answered.state = "answered";
    if (!peer.taken.includes(message.id)) peer.taken = [...peer.taken, message.id].slice(-TAKEN);
    if (!peer.ack.includes(message.id)) peer.ack.push(message.id);
    if (refused) peer.refused.push(message.id);
    this.store.save();
  }

  private post<T>(name: string, path: string, schema: z.ZodType<T>, body: unknown): Promise<T> {
    const init = {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      // Asking now and then is no reason to keep a machine that may sleep awake.
      passive: true,
    };
    return this.opts.machines.ask(name, `/linked${LINK_PATH}${path}`, schema, init, ANSWER);
  }

  private peer(name: string): Peer {
    const peer = this.store.value.machines[name];
    if (!peer?.id || !this.opts.machines.has(name)) throw new LinkedError(`no Meatspace is linked on ${name}`, 404);
    return peer;
  }

  private space(name: string, id: string): LinkedSpace {
    const space = this.peer(name).spaces.find((s) => s.id === id);
    if (!space) throw new LinkedError(`this space was removed on ${name}`, 404);
    return space;
  }

  list(): LinkedMachine[] {
    return Object.entries(this.store.value.machines)
      .filter(([name, peer]) => peer.id && this.opts.machines.has(name))
      .map(([machine, peer]) => ({
        machine,
        reachable: this.reachable(machine),
        shared: peer.shared.filter((id) => this.opts.spaces.has(id)),
        spaces: peer.spaces.map((s) => ({ ...s, unread: (s.repliedAt ?? "") > (peer.seen[s.id] ?? "") })),
      }))
      .sort((a, b) => a.machine.localeCompare(b.machine));
  }

  private reachable(name: string): boolean {
    return this.opts.machines.connected(name) && this.asked.get(name)?.reachable === true;
  }

  /** Sets which of the spaces here the agents of the Meatspace on `name` can message. The user's to say. */
  async share(name: string, spaces: string[]) {
    const peer = this.peer(name);
    peer.shared = [...new Set(spaces)].filter((id) => this.opts.spaces.has(id));
    this.store.save();
    await this.sync(name);
  }

  /** The chat of a space there, which the user now has seen, with what was sent that isn't in it yet. */
  async chat(name: string, id: string): Promise<LinkedSpaceChat> {
    const space = this.space(name, id);
    const peer = this.peer(name);
    await this.opts.machines.wake(name)?.catch(() => undefined);
    const key = `${name}/${id}`;
    let chat: LinkChat = { items: this.chats.get(key)?.items ?? [] };
    let error: string | undefined;
    try {
      chat = await this.opts.machines.ask(name, `/linked${LINK_PATH}/spaces/${id}/chat`, LinkChat, {}, ANSWER);
      this.chats.delete(key);
      this.chats.set(key, chat);
      const oldest = this.chats.keys().next().value;
      if (this.chats.size > CHATS_KEPT && oldest !== undefined) this.chats.delete(oldest);
      if (space.repliedAt && space.repliedAt !== peer.seen[id]) {
        peer.seen[id] = space.repliedAt;
        this.store.save();
      }
    } catch (e) {
      error = (e as Error).message;
    }
    // Asked after the chat was read, so what's in it isn't still shown as on its way.
    if (!error && peer.sent.some((s) => s.space === id && s.state === "queued")) {
      await this.asked.get(name)?.busy;
      await this.sync(name);
    }
    // An agent's message isn't the user's, to be shown as theirs.
    const mine = peer.sent.filter((s) => s.space === id && s.by.kind === "user");
    return {
      ...chat,
      space,
      reachable: this.reachable(name),
      ...(error && { error }),
      pending: mine
        .filter((s) => s.state === "waiting" || s.state === "queued" || s.state === "failed")
        .map(({ id, text, state, error }) => ({ id, text, state, ...(error && { error }) })),
    };
  }

  /** Drops a message of the user's that wasn't sent, once they've seen it. */
  dismiss(name: string, id: string) {
    const peer = this.peer(name);
    peer.sent = peer.sent.filter((s) => !(s.id === id && s.state === "failed" && s.by.kind === "user"));
    this.store.save();
  }

  /** Sends to a space there; kept and tried again while it can't be reached. `call`: a tool call, which sends once. */
  async send(name: string, space: string, text: string, by: Sender, call?: string) {
    this.space(name, space);
    const peer = this.peer(name);
    let sent = call === undefined ? undefined : peer.sent.find((s) => s.call === call);
    if (!sent) {
      if (peer.sent.filter((s) => s.state === "waiting").length >= SENT)
        throw new LinkedError(`too much is waiting for the Meatspace on ${name} already`, 409);
      sent = {
        id: randomUUID(),
        space,
        text: text.slice(0, LINK_LIMITS.text),
        by,
        at: new Date().toISOString(),
        state: "waiting",
        ...(call && { call }),
      };
      // What still waits to go is never dropped; of the rest, the newest are kept.
      const done = peer.sent.filter((s) => s.state !== "waiting").slice(-SENT);
      peer.sent = [...peer.sent.filter((s) => s.state === "waiting" || done.includes(s)), sent];
      if (by.kind === "agent") {
        const asker: [string, string] = [sent.id, by.space];
        peer.askers = [...peer.askers, asker].slice(-ANSWERABLE);
      }
      this.store.save();
    }
    await this.opts.machines.wake(name)?.catch(() => undefined);
    await this.push(name, sent);
    return { id: sent.id, state: sent.state, ...(sent.error && { error: sent.error }) };
  }

  private push(name: string, sent: Sent): Promise<void> {
    const under = this.pushing.get(sent.id);
    if (under) return under;
    // On hold, it waits: nothing of a copy's goes out.
    if (sent.state !== "waiting" || this.opts.onHold) return Promise.resolve();
    const { by } = sent;
    const message: LinkMessage = {
      id: sent.id,
      space: sent.space,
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
    const pushing = this.post(name, "/messages", LinkTaken, message)
      .then(
        ({ state }) => {
          sent.state = state;
        },
        (e) => {
          // It said no; anything else is that it couldn't be reached.
          if (e instanceof AnswerError && e.status >= 400 && e.status < 500)
            Object.assign(sent, { state: "failed", error: e.message });
          else this.later.set(sent.id, Date.now() + RETRY_MS);
        },
      )
      .finally(() => {
        this.pushing.delete(sent.id);
        this.store.save();
      });
    this.pushing.set(sent.id, pushing);
    return pushing;
  }

  /** What agents are told of the spaces there, to message them. */
  spaces(): { machine: string; space: LinkedSpace }[] {
    return this.list().flatMap(({ machine, spaces }) => spaces.map(({ unread: _, ...space }) => ({ machine, space })));
  }
}
