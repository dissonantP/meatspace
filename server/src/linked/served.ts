import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  type InboxEntry,
  LINK_LIMITS,
  type LinkChat,
  type LinkChatItem,
  LinkContact,
  type LinkedSpace,
  type LinkMessage,
  LinkOutgoing,
  type LinkSentState,
  type LinkSync,
  type LinkSynced,
  type Space,
  type WaitingRequest,
  withoutMarkers,
} from "@meatspace/shared";
import { z } from "zod";
import type { ActivityLog } from "../activity/log";
import type { AgentManager } from "../agents/manager";
import { CONTROLLER, CONTROLLER_LIMITED } from "../agents/off-machine";
import { ChainError } from "../chain/chain";
import type { InboxStore } from "../chain/inbox";
import type { SpaceDescriptions } from "../chain/space-descriptions";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceStore } from "../spaces/store";
import { stored } from "./store";

/** The most of what waits to be collected, and of the calls remembered so that none is sent twice. */
const MOST_WAITING = LINK_LIMITS.waiting;
/** It asks every few seconds: silent for this long, it isn't collecting. */
const SILENT_MS = 2 * 60_000;

const Waiting = LinkOutgoing.extend({ call: z.string().optional() });
const State = z.object({
  id: z.string(),
  /** The Meatspace that asked last. */
  by: z.string().optional(),
  contacts: z.array(LinkContact),
  outbox: z.array(Waiting),
  /** The tool calls whose messages were queued, and their ids. */
  calls: z.array(z.tuple([z.string(), z.string()])),
  /** When each space's agent last finished a reply. */
  repliedAt: z.record(z.string(), z.string()),
});

/** What the inbox entry of a message from the linked Meatspace is kept as. */
const entryId = (id: string) => `linked.${id}`;

export type ServedOptions = {
  dataDir: string;
  spaces: SpaceStore;
  spaceAgents: SpaceAgents;
  agents: AgentManager;
  inbox: InboxStore;
  activity: ActivityLog;
  descriptions: SpaceDescriptions;
};

/**
 * What this Meatspace gives the one linked to it (see net/link-socket.ts), which has full control of this one: its
 * spaces and their chats, messages to them, and what its agents wrote to the spaces shared with them, which waits
 * here until it's collected.
 */
export class Served {
  private readonly store: ReturnType<typeof stored<z.output<typeof State>>>;
  private readonly taking = new Map<string, Promise<unknown>>();
  private askedAt = 0;

  constructor(private readonly opts: ServedOptions) {
    const file = join(opts.dataDir, "linked-served.json");
    const fresh = !existsSync(file);
    this.store = stored(file, State, () => ({
      id: randomUUID(),
      contacts: [],
      outbox: [],
      calls: [],
      repliedAt: {},
    }));
    // The id is what the other side knows this one by, from the first it's asked.
    if (fresh) this.store.save();
    // Whoever asked before a restart still has this one's turn to ask.
    if (this.store.value.by !== undefined) this.askedAt = Date.now();
    opts.agents.on((e) => {
      if (e.type !== "turn_end" || !opts.agents.lastMessage(e.id)) return;
      const space = opts.agents.get(e.id)?.spaceId;
      if (!space) return;
      this.store.value.repliedAt[space] = new Date().toISOString();
      this.store.save();
    });
  }

  get id(): string {
    return this.store.value.id;
  }

  /** The spaces the linked Meatspace shares with this one's agents. */
  contacts(): LinkContact[] {
    return this.store.value.contacts;
  }

  /** Whether the linked Meatspace has asked for what waits lately. */
  collecting(): boolean {
    return Date.now() - this.askedAt < SILENT_MS;
  }

  sync(asked: z.output<typeof LinkSync>): LinkSynced {
    const state = this.store.value;
    // One at a time: two taking turns would drop each other's shared spaces and what waits for them.
    if (state.by !== undefined && state.by !== asked.id && this.collecting())
      throw new ChainError("another Meatspace is linked to this one");
    this.askedAt = Date.now();
    // Another one than before: what was shared by that one, and written to it, isn't this one's.
    if (state.by !== asked.id) {
      if (state.by !== undefined) Object.assign(state, { contacts: [], outbox: [] });
      state.by = asked.id;
      this.store.save();
    }
    const acked = new Set(asked.ack);
    for (const m of state.outbox) if (asked.refused.includes(m.id)) this.tellRefused(m);
    const outbox = state.outbox.filter((m) => !acked.has(m.id));
    const changed =
      outbox.length !== state.outbox.length || JSON.stringify(asked.contacts) !== JSON.stringify(state.contacts);
    state.outbox = outbox;
    state.contacts = asked.contacts;
    if (changed) this.store.save();
    return {
      id: state.id,
      spaces: this.opts.spaces
        .list()
        .slice(0, LINK_LIMITS.spaces)
        .map((s) => this.shown(s)),
      outbox: outbox
        .filter((m) => !asked.holding.includes(m.id))
        .slice(0, LINK_LIMITS.collect)
        .map(({ call: _, ...m }) => m),
      // What's asked about was taken once: with no entry left, it was taken out here before the agent got it.
      states: Object.fromEntries(asked.track.map((id) => [id, this.stateOf(id)[0] ?? "failed"])),
    };
  }

  /** An agent here was told its message waits to be collected: it's told that it won't be. */
  private tellRefused({ id, from }: z.output<typeof Waiting>) {
    const { spaceAgents, inbox } = this.opts;
    const entry = `linked.refused.${id}`;
    if (!spaceAgents.of(from.space) || inbox.get(entry)) return;
    const text = "Your message to another Meatspace wasn't taken there: it isn't open to it any more.";
    void spaceAgents
      .post(from.space, { id: entry, from: null, kind: "linked", sender: "Meatspace", text })
      .catch((e) => console.error(`telling ${from.space} its message was refused:`, (e as Error).message));
  }

  private shown({ id, parentId, name }: Space): LinkedSpace {
    const repliedAt = this.store.value.repliedAt[id];
    return {
      id,
      ...(parentId && { parentId }),
      name,
      ...this.opts.descriptions.field(id),
      state: this.opts.spaceAgents.stateOf(id).state,
      ...(repliedAt && { repliedAt }),
    };
  }

  /** How a message from there stands; nothing if it isn't known. */
  private stateOf(id: string): LinkSentState[] {
    const entry = this.opts.inbox.get(entryId(id));
    if (!entry) return [];
    if (!entry.deliveredAt) return ["queued"];
    const space = this.opts.agents.get(entry.to)?.spaceId;
    const replied = space === undefined ? undefined : this.store.value.repliedAt[space];
    return [replied && replied > entry.deliveredAt ? "answered" : "delivered"];
  }

  /** Puts a message from the linked Meatspace in the space's agent's inbox, once however often it comes. */
  async take(message: LinkMessage): Promise<LinkSentState> {
    const before = this.taking.get(message.id);
    if (before) await before.catch(() => undefined);
    if (!this.opts.inbox.get(entryId(message.id))) {
      const taking = this.post(message);
      this.taking.set(message.id, taking);
      await taking.finally(() => this.taking.delete(message.id));
    }
    return this.stateOf(message.id)[0] ?? "queued";
  }

  private async post({ id, space, text, from }: LinkMessage): Promise<InboxEntry> {
    // As here: an agent's message starts no agent there may be no leave to start.
    if (from.kind === "agent" && this.opts.spaces.has(space) && !this.opts.spaceAgents.of(space))
      throw new ChainError("that space has no agent yet: only the user can start it");
    const entry =
      from.kind === "user"
        ? // The user's own words, as if typed here: they have full control of this Meatspace.
          { kind: "user" as const, wrote: text, fromHost: CONTROLLER }
        : {
            kind: "linked" as const,
            sender: `${from.name} (linked Meatspace)`,
            replyTo: `reply:${id}`,
            fromHost: from.limited ? CONTROLLER_LIMITED : CONTROLLER,
          };
    return this.opts.spaceAgents.post(space, { id: entryId(id), from: null, text, ...entry });
  }

  /**
   * Queues what the agent of the space `from` writes: to a shared space, or in answer to a message from there. It
   * waits until the linked Meatspace collects it. `call`: the tool call, which sends it once.
   */
  queue(from: string, to: { contact: string } | { reply: string }, text: string, call?: string): string {
    const state = this.store.value;
    const before = state.calls.find(([c]) => c === call)?.[1];
    if (before) return before;
    if ("contact" in to && !state.contacts.some((c) => c.id === to.contact))
      throw new ChainError(`no contact ${to.contact}: list_spaces has those there are`);
    if ("reply" in to && this.opts.inbox.get(entryId(to.reply))?.kind !== "linked")
      throw new ChainError(`there's no message ${to.reply} to answer`);
    if (state.outbox.length >= MOST_WAITING)
      throw new ChainError("too much is waiting for the linked Meatspace already");
    const id = randomUUID();
    state.outbox.push({
      id,
      ...("contact" in to ? { to: to.contact } : { replyTo: to.reply }),
      from: { space: from, name: this.opts.spaces.get(from).name.slice(0, LINK_LIMITS.name) },
      text: text.slice(0, LINK_LIMITS.text),
    });
    if (call) state.calls = [...state.calls, [call, id] as [string, string]].slice(-MOST_WAITING);
    this.store.save();
    return id;
  }

  /** The chat of the space's agent, the newest of it. */
  chat(spaceId: string): LinkChat {
    this.opts.spaces.get(spaceId);
    const agent = this.opts.spaceAgents.of(spaceId);
    // All of it, as newest() keeps the last that are shown, whatever came between them.
    const events = agent ? this.opts.activity.read(agent.id, 0, Number.MAX_SAFE_INTEGER).events : [];
    const said = events.filter(
      (e) => e.type === "prompt" || e.type === "error" || (e.type === "message" && e.role === "agent"),
    );
    // Only those that can be shown are read further.
    const items = said.slice(-LINK_LIMITS.items).flatMap((e): LinkChatItem[] => {
      const at = e.ts;
      if (e.type === "prompt") return [{ at, ...this.prompted(e) }];
      if (e.type === "message" && e.role === "agent") {
        const text = withoutMarkers(e.text);
        return text ? [{ at, kind: "agent", text }] : [];
      }
      if (e.type === "error") return [{ at, kind: "note", text: e.message }];
      return [];
    });
    const waiting = this.opts.spaceAgents.stateOf(spaceId).waiting;
    return { items: newest(items), ...(waiting && { waiting: asked(waiting).slice(0, LINK_LIMITS.description) }) };
  }

  private prompted(e: { entry?: string | undefined; text: string; wrote?: string | undefined; byAgent?: boolean }) {
    const entry = e.entry ? this.opts.inbox.get(e.entry) : undefined;
    if (!entry) {
      // Only what the user wrote goes as theirs: Meatspace and agents prompt it too.
      if (e.wrote !== undefined) return { kind: "you" as const, text: e.wrote };
      return { kind: "from" as const, from: e.byAgent ? "Agent" : "Meatspace", text: e.text };
    }
    if (entry.kind === "user") return { kind: "you" as const, text: entry.wrote ?? entry.text };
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
