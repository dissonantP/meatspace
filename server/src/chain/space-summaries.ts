import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BriefingCursor, type SpaceSummary, SummaryText } from "@meatspace/shared";
import { z } from "zod";
import type { ActivityLog } from "../activity/log";
import type { SpaceState } from "../handover/state";
import { writeJsonFile } from "../json-file";
import { SpaceNotFoundError, type SpaceStore } from "../spaces/store";
import { type Briefings, type Found, USER } from "./briefings";
import type { SpaceDescriptions } from "./space-descriptions";
import { localTime, toReader } from "./summaries";

/** Where the user last looked in a space, and the summary they saw last. */
const Bookmark = z.object({ cursor: BriefingCursor, last: SummaryText.optional() });
type Bookmark = z.infer<typeof Bookmark>;
const Stored = z.record(z.string(), Bookmark);
type Summary = { text?: string; error?: string };
/** A summary being written, from inputs keyed by `key`; `done` once it's settled. */
type Written = { key: string; at: string; summary: Promise<Summary>; done?: true };

export type SpaceSummariesOptions = {
  spaces: SpaceStore;
  activity: ActivityLog;
  briefings: Briefings;
  descriptions: SpaceDescriptions;
  dataDir: string;
};

/**
 * Each space's Summary: what happened in it and its subspaces since the user's bookmark there,
 * written from the same changes as agents' briefings. Bookmarks, with the summary seen last, are kept
 * in `<data>/space-summaries.json`; before the first, a summary covers everything. A read returns
 * the space's description as it is.
 */
export class SpaceSummaries {
  private readonly file: string;
  private readonly bookmarks: Map<string, Bookmark>;
  /** The summary each space's last read returned, and the activity log's pos it was read at, for `markSeen` to keep. */
  private readonly shown = new Map<string, { pos: number; summary: SummaryText }>();
  /** The last summary written per space, by what it was written from, so reading again with nothing new doesn't run the summarizer. */
  private readonly written = new Map<string, Written>();

  constructor(private readonly opts: SpaceSummariesOptions) {
    this.file = join(opts.dataDir, "space-summaries.json");
    this.bookmarks = new Map(
      existsSync(this.file) ? Object.entries(Stored.parse(JSON.parse(readFileSync(this.file, "utf8")))) : [],
    );
  }

  /** With `wait` false, a summary still being written isn't waited for: the read returns `updating` with the last one seen. `forAgent`: refused if it has the words of one that isn't heard, closed ones included. */
  async read(spaceId: string, { wait = true, forAgent = false } = {}): Promise<SpaceSummary> {
    const { briefings, descriptions } = this.opts;
    this.mustHave(spaceId);
    const { cursor: bookmark, last: seen } = this.bookmarks.get(spaceId) ?? {};
    // Whose words that one has isn't known.
    const last = forAgent ? undefined : seen;
    const cursor = briefings.snapshot();
    const since = bookmark?.at ?? null;
    const found = briefings.changes(
      USER,
      { kind: "space", spaceId },
      bookmark ?? { pos: 0, at: new Date(0).toISOString() },
    );
    if (forAgent && found && !briefings.allHeard(found)) throw new NotHeardError();
    const described = () => descriptions.field(spaceId);
    if (!found) return { since, cursor, ...(last && { last }), ...described() };
    const written = this.summaryOf(spaceId, found, bookmark);
    if (!wait && !written.done) return { since, cursor, updating: true, ...(last && { last }), ...described() };
    const { text, error } = await written.summary;
    if (error) return { since, cursor, error, ...described() };
    const summary = { text: toReader(text ?? ""), at: written.at, since };
    this.shown.set(spaceId, { pos: cursor.pos, summary });
    return { since, cursor, summary, ...described() };
  }

  /**
   * Moves the space's bookmark to `cursor` (one `read` returned), keeping the summary that read
   * showed as the last one seen. A cursor behind the bookmark (an older read) changes nothing; one
   * past what exists now is refused.
   */
  markSeen(spaceId: string, cursor: BriefingCursor) {
    this.mustHave(spaceId);
    if (cursor.pos > this.opts.activity.last() || Date.parse(cursor.at) > Date.now())
      throw new SpaceSummaryError("that cursor is ahead of the activity log");
    const bookmark = this.bookmarks.get(spaceId);
    if (bookmark && cursor.pos <= bookmark.cursor.pos) return;
    const shown = this.shown.get(spaceId);
    const last = shown?.pos === cursor.pos ? shown.summary : bookmark?.last;
    this.bookmarks.set(spaceId, { cursor, ...(last && { last }) });
    for (const id of this.bookmarks.keys()) if (!this.opts.spaces.has(id)) this.bookmarks.delete(id);
    this.shown.delete(spaceId);
    this.save();
  }

  /**
   * See handover/state.ts: the bookmarks, with the summary seen last. A position counts in one Meatspace's log, so it's
   * found again by its time among the handed spaces' logs, which are imported before.
   */
  handover(): SpaceState<z.infer<typeof Stored>> {
    return {
      schema: Stored,
      export: ({ spaces }) => Object.fromEntries([...this.bookmarks].filter(([id]) => spaces.has(id))),
      import: (part, { spaces, logs }) => {
        const seen = [...logs].flatMap((id) => this.opts.activity.events(id));
        for (const [id, { cursor, last }] of Object.entries(part)) {
          if (!spaces.has(id) || this.bookmarks.has(id)) continue;
          const pos = seen.reduce((most, e) => (e.ts <= cursor.at ? Math.max(most, e.pos) : most), 0);
          this.bookmarks.set(id, { cursor: { pos, at: cursor.at }, ...(last && { last }) });
        }
        this.save();
      },
      drop: ({ spaces }) => {
        for (const id of spaces) {
          this.bookmarks.delete(id);
          this.shown.delete(id);
          this.written.delete(id);
        }
        this.save();
      },
    };
  }

  private save() {
    writeJsonFile(this.file, Object.fromEntries(this.bookmarks));
  }

  /** The summary of `found`, the one already written if nothing changed since. A failed one isn't kept, so the next read tries again. */
  private summaryOf(spaceId: string, found: Found, bookmark: BriefingCursor | undefined) {
    const { briefings, activity } = this.opts;
    const key = JSON.stringify([bookmark?.pos, found.changes.map((c) => [c.session.id, activity.last(c.session.id)])]);
    const kept = this.written.get(spaceId);
    if (kept?.key === key) return kept;
    const summary = briefings
      .brief(USER, found, bookmark ? `you last looked (${localTime(bookmark.at)})` : "the start", {
        audience: "the person who owns these spaces",
        withFacts: false,
      })
      // With nothing in the log to write from (e.g. only a report), the facts are the summary.
      .then(({ summary }) =>
        summary.text || summary.error
          ? summary
          : {
              text:
                found.changes.flatMap((c) => briefings.fact(c, c.place, { forPeople: true }) ?? []).join("\n") ||
                undefined,
            },
      );
    const written: Written = { key, at: new Date().toISOString(), summary };
    this.written.set(spaceId, written);
    const forget = () => {
      if (this.written.get(spaceId) === written) this.written.delete(spaceId);
    };
    summary.then((s) => {
      written.done = true;
      if (s.error) forget();
    }, forget);
    return written;
  }

  private mustHave(spaceId: string) {
    if (!this.opts.spaces.has(spaceId)) throw new SpaceNotFoundError(`no space ${spaceId}`);
  }
}

export class SpaceSummaryError extends Error {}

/** An agent asked for a summary with the words of one it isn't given. */
export class NotHeardError extends Error {
  constructor() {
    super(
      "agents on another machine worked in there, and the user's setting for that machine keeps what they say from other agents",
    );
  }
}
