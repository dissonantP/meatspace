import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type AgentSession, HOME_SPACE_ID } from "@meatspace/shared";
import { z } from "zod";
import type { SpaceState } from "../handover/state";
import { writeJsonFile } from "../json-file";

/** A closing that a briefing says: a line of fact, at a time. */
export const Closed = z.object({
  at: z.string(),
  text: z.string(),
  /** A manager closing its own space after it reported: briefings only count these. */
  routine: z.boolean().optional(),
});
export type Closed = z.infer<typeof Closed>;

/**
 * Where a closing is read from: the space it happened in (`home`), or, when that space is gone too
 * (it was deleted with its subtree), the space it hung under (`parentId`), which reads it as it
 * would a child space's.
 */
const Place = z.object({ at: z.string(), home: z.string(), gone: z.boolean(), parentId: z.string().nullable() });
export type Place = z.infer<typeof Place>;

/** A session that ended: it's no longer listed, so its unbriefed activity is read from here. */
const ClosedSession = Place.extend({
  session: z.custom<AgentSession>(),
  place: z.array(z.string()),
  /** For a session that still runs (its space moved): only what it did after log position `floor` and by `cap` is read from here. */
  window: z.object({ floor: z.number(), cap: z.number() }).optional(),
});
export type ClosedSession = z.infer<typeof ClosedSession>;
export const ClosedLine = Place.extend({ text: z.string(), routine: z.boolean().optional() });
export type ClosedLine = z.infer<typeof ClosedLine>;
/** Where and when a space was last moved. What happened under it before is read as under its old parent. */
const Moved = z.object({ pos: z.number(), at: z.string() });
export type Moved = z.infer<typeof Moved>;
const Stored = z.object({
  sessions: z.array(ClosedSession),
  lines: z.array(ClosedLine),
  moved: z.record(z.string(), Moved).default({}),
});

/**
 * What closed (spaces deleted, sessions ended) and hasn't been told to every reader yet, kept in
 * `<data>/closures.json` until every reader is past it.
 */
export class Closures {
  private readonly file: string;
  private stored: z.infer<typeof Stored>;

  constructor(dataDir: string) {
    this.file = join(dataDir, "closures.json");
    this.stored = existsSync(this.file)
      ? Stored.parse(JSON.parse(readFileSync(this.file, "utf8")))
      : { sessions: [], lines: [], moved: {} };
  }

  add(sessions: ClosedSession[], lines: ClosedLine[]) {
    this.stored = {
      ...this.stored,
      sessions: [...this.stored.sessions, ...sessions],
      lines: [...this.stored.lines, ...lines],
    };
    this.save();
  }

  /** Space `id` was moved at `moved`. */
  setMoved(id: string, moved: Moved) {
    this.stored = { ...this.stored, moved: { ...this.stored.moved, [id]: moved } };
    this.save();
  }

  moved(id: string): Moved | undefined {
    return this.stored.moved[id];
  }

  /** Earlier closings in the `gone` spaces (or under them) now hang under `parentId`, the parent of the space deleted. */
  adopt(gone: Set<string>, parentId: string | null) {
    const move = <T extends Place>(e: T): T =>
      (e.gone ? !!e.parentId && gone.has(e.parentId) : gone.has(e.home)) ? { ...e, gone: true, parentId } : e;
    this.stored = { ...this.stored, sessions: this.stored.sessions.map(move), lines: this.stored.lines.map(move) };
    this.save();
  }

  /** The sessions closed in `spaces` (or hanging under one of `parents`) after `after` (a time) and by `upTo`. */
  sessionsIn(spaces: Set<string>, parents: Set<string>, after: string, upTo?: string): ClosedSession[] {
    return this.stored.sessions.filter((e) => within(e, spaces, parents, after, upTo));
  }

  linesIn(spaces: Set<string>, parents: Set<string>, after: string, upTo?: string): ClosedLine[] {
    return this.stored.lines.filter((e) => within(e, spaces, parents, after, upTo));
  }

  session(id: string): AgentSession | undefined {
    return this.stored.sessions.find((e) => e.session.id === id)?.session;
  }

  /** The newest closing under each ancestor of where it was read from, as a time. */
  newest(up: (e: Place) => string[]): Map<string, string> {
    const by = new Map<string, string>();
    for (const e of [...this.stored.sessions, ...this.stored.lines])
      for (const id of up(e)) if ((by.get(id) ?? "") < e.at) by.set(id, e.at);
    return by;
  }

  /** Drops what `done` says every reader is past, and the moves of spaces that are gone. */
  prune(done: (e: Place) => boolean, exists: (id: string) => boolean = () => true) {
    const moved = Object.fromEntries(Object.entries(this.stored.moved).filter(([id]) => exists(id)));
    const sessions = this.stored.sessions.filter((e) => !done(e));
    const lines = this.stored.lines.filter((e) => !done(e));
    if (
      sessions.length === this.stored.sessions.length &&
      lines.length === this.stored.lines.length &&
      Object.keys(moved).length === Object.keys(this.stored.moved).length
    )
      return;
    this.stored = { sessions, lines, moved };
    this.save();
  }

  private save() {
    writeJsonFile(this.file, this.stored);
  }

  /**
   * See handover/state.ts. What closed in handed spaces isn't taken along: it's only for briefings not yet given, and
   * those start afresh on the other side. It's only dropped here, so no one is told of it.
   */
  handover(): SpaceState<null> {
    return {
      schema: z.null(),
      export: () => null,
      import: () => {},
      drop: ({ spaces }) => {
        const kept = <T extends Place>(e: T) => !spaces.has(e.home);
        this.stored = {
          sessions: this.stored.sessions.filter(kept),
          lines: this.stored.lines.filter(kept),
          moved: Object.fromEntries(Object.entries(this.stored.moved).filter(([id]) => !spaces.has(id))),
        };
        this.save();
      },
    };
  }
}

const within = (e: Place, spaces: Set<string>, parents: Set<string>, after: string, upTo?: string) =>
  e.at > after &&
  (upTo === undefined || e.at <= upTo) &&
  (e.gone ? parents.has(e.parentId ?? HOME_SPACE_ID) : spaces.has(e.home));
