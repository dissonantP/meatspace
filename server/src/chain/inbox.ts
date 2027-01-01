import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type EntryOrigin, HERE, InboxEntry, InboxEntryList } from "@meatspace/shared";
import { linkOrigin } from "../agents/off-machine";
import { addNew, type SpaceState } from "../handover/state";
import { writeJsonFile } from "../json-file";
import { originOfEntry, saidElsewhere } from "./origin";

const deliverable = (e: InboxEntry) => !e.deliveredAt && e.kind !== "briefing";

/** What a handed agent really sends another: the prompt's heading says it's that agent's word (see Chain.promptFor). */
const SAYS_WHOSE = new Set<InboxEntry["kind"]>(["brief", "message", "report"]);

/** Every agent's inbox, in `<config>/inbox.json`, so entries waiting for delivery survive a restart. */
export class InboxStore {
  private readonly file: string;
  private entries: InboxEntry[];
  private readonly listeners = new Set<() => void>();

  constructor(dataDir: string) {
    this.file = join(dataDir, "inbox.json");
    this.entries = existsSync(this.file) ? InboxEntryList.parse(JSON.parse(readFileSync(this.file, "utf8"))) : [];
  }

  /** A session's entries, oldest first: delivered ones, then the ones waiting. */
  of(to: string): InboxEntry[] {
    return this.entries.filter((e) => e.to === to);
  }

  /** A session's entries waiting for delivery, oldest first. */
  waiting(to: string): InboxEntry[] {
    return this.entries.filter((e) => e.to === to && !e.deliveredAt);
  }

  /** Calls `listener` after every change; returns the function that stops it. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Every entry created after `at` (an ISO time), oldest first. */
  since(at: string): InboxEntry[] {
    return this.entries.filter((e) => e.createdAt > at);
  }

  /** Every entry an agent sent, waiting or delivered. */
  fromAgents(): InboxEntry[] {
    return this.entries.filter((e) => e.from !== null);
  }

  /** The sessions with entries waiting to be delivered. */
  recipients(): string[] {
    return [...new Set(this.entries.filter(deliverable).map((e) => e.to))];
  }

  /** The session's oldest entry waiting for delivery; briefings aren't, they wait for its next prompt (see `heldBriefings`). */
  next(to: string, passing?: (id: string) => boolean): InboxEntry | undefined {
    return this.entries.find((e) => e.to === to && deliverable(e) && !passing?.(e.id));
  }

  /** The briefings waiting for `to`'s next prompt, oldest first: they never start a turn of their own. */
  heldBriefings(to: string): InboxEntry[] {
    return this.entries.filter((e) => e.to === to && !e.deliveredAt && e.kind === "briefing");
  }

  /** Whether the message `idThere` from a Site on `host` has come before. */
  hasFrom(host: string, idThere: string): boolean {
    return this.entries.some((e) => e.idThere === idThere && saidElsewhere(e) === host);
  }

  get(id: string): InboxEntry | undefined {
    return this.entries.find((e) => e.id === id);
  }

  /** Adds an entry, with an id of its own unless it's given one that no other has. `createdAt`: now, if left out. */
  add({
    id = randomUUID(),
    createdAt = new Date().toISOString(),
    ...entry
  }: Omit<InboxEntry, "id" | "createdAt" | "origin"> & {
    origin: EntryOrigin;
    id?: string | undefined;
    createdAt?: string | undefined;
  }): InboxEntry {
    if (this.get(id)) throw new Error(`there's an inbox entry ${id} already`);
    const added = InboxEntry.parse({ ...entry, id, createdAt });
    this.entries = [...this.entries, added];
    this.save();
    return added;
  }

  /** Takes the entries waiting that match `which` back out, undelivered. */
  withdraw(which: (e: InboxEntry) => boolean) {
    const kept = this.entries.filter((e) => e.deliveredAt || !which(e));
    if (kept.length === this.entries.length) return;
    this.entries = kept;
    this.save();
  }

  /** Puts `text` in place of the waiting briefings that `which` says have an agent's words that may not be told any more. */
  withdrawWords(which: (e: InboxEntry) => boolean, text: string) {
    const isIt = (e: InboxEntry) => !e.deliveredAt && e.kind === "briefing" && which(e);
    if (!this.entries.some(isIt)) return;
    this.entries = this.entries.map((e) => (isIt(e) ? { ...e, text, quotes: undefined } : e));
    this.save();
  }

  /** Replaces the text of an entry still waiting. */
  edit(id: string, text: string) {
    this.entries = this.entries.map((e) => {
      if (e.id !== id || e.deliveredAt) return e;
      if (e.wrote === undefined) return { ...e, text };
      const onTop = e.text.slice(0, e.text.length - e.wrote.length);
      return { ...e, text, wrote: text.startsWith(onTop) ? text.slice(onTop.length) : text };
    });
    this.save();
  }

  /** Swaps the places of two entries, so the one that was first is delivered after the other. */
  swap(a: string, b: string) {
    this.entries = this.entries.map((e, _i, all) => {
      if (e.id !== a && e.id !== b) return e;
      const other = all.find((x) => x.id === (e.id === a ? b : a));
      return other ?? e;
    });
    this.save();
  }

  /** Gives the entries waiting for `from` to `to`, which takes over from it. */
  handOver(from: string, to: string) {
    this.entries = this.entries.map((e) => (e.to === from && !e.deliveredAt ? { ...e, to } : e));
    this.save();
  }

  /** Marks a delivered entry as owing its sender a report. */
  owe(id: string) {
    this.entries = this.entries.map((e) => (e.id === id ? { ...e, owed: true } : e));
    this.save();
  }

  /** The entries `to` owes a report for. */
  owed(to: string): InboxEntry[] {
    return this.entries.filter((e) => e.to === to && e.owed);
  }

  /** Whether `to` owes a report for any entry. */
  owing(to: string): boolean {
    return this.entries.some((e) => e.to === to && e.owed);
  }

  /** The sessions that owe a report. */
  owers(): string[] {
    return [...new Set(this.entries.filter((e) => e.owed).map((e) => e.to))];
  }

  /** `to` has reported back (or Meatspace has for it): it owes nothing now. */
  settle(to: string, which: (e: InboxEntry) => boolean = () => true) {
    if (!this.owed(to).some(which)) return;
    this.entries = this.entries.map((e) => {
      if (e.to !== to || !e.owed || !which(e)) return e;
      const { owed: _, ...rest } = e;
      return rest;
    });
    this.save();
  }

  delivered(id: string) {
    const deliveredAt = new Date().toISOString();
    this.entries = this.entries.map((e) => (e.id === id ? { ...e, deliveredAt } : e));
    this.save();
  }

  private save() {
    writeJsonFile(this.file, this.entries);
    for (const listener of this.listeners) listener();
  }

  /** See handover/state.ts: the handed agents' inboxes. */
  handover(): SpaceState<InboxEntry[]> {
    return {
      schema: InboxEntryList,
      export: ({ sessions }) => this.entries.filter((e) => sessions.has(e.to)),
      import: (part, { spaces, sessions, origin, from, words }) => {
        const arriving = part
          .filter((e) => sessions.has(e.to) && !this.get(e.id))
          .map(({ fromHost: _, quotes, link: __, ...entry }) => {
            const { by, at } = originOfEntry({ ...entry, fromHost: _ });
            // What Meatspace itself wrote is about the space it went to.
            const said = entry.fromSpace ?? (entry.from === null ? entry.toSpace : undefined);
            // Nothing that arrives is this user's: what they wrote there is the old Meatspace's user's.
            const written = by === "user" ? linkOrigin(from, "user") : origin(at === HERE ? undefined : at, said);
            const quoted = quotes?.flatMap((q) => origin(q, undefined) ?? []);
            // A waiting one stays what it was only if it says whose it is and a handed agent sent it. Any other could be
            // taken for the user's, Meatspace's or a manager's: it's a person's elsewhere instead, and owes no report.
            const theirs =
              !entry.deliveredAt && !(SAYS_WHOSE.has(entry.kind) && entry.from !== null && sessions.has(entry.from));
            const there = theirs ? (written ?? linkOrigin(from)) : written;
            return {
              ...entry,
              ...("text" in entry && entry.text && { text: words(entry.text) }),
              ...(theirs && {
                kind: "linked" as const,
                person: true,
                from: null,
                fromSpace: undefined,
                owed: undefined,
                brief: undefined,
                theirs: undefined,
                replyTo: undefined,
                sender: undefined,
                request: undefined,
                task: undefined,
                about: undefined,
              }),
              byUser: undefined,
              toSpace: entry.toSpace && spaces.has(entry.toSpace) ? entry.toSpace : undefined,
              origin: { by, at: there ?? HERE },
              ...(there && { fromHost: there }),
              ...(quoted?.length && { quotes: quoted }),
            };
          });
        this.entries = addNew(this.entries, arriving, (e) => e.id);
        this.save();
      },
      drop: ({ sessions }) => {
        this.entries = this.entries.filter((e) => !sessions.has(e.to));
        this.save();
      },
    };
  }
}
