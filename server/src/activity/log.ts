import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ACTIVITY_VERSION, ActivityEvent, type ActivityPage, type ActivityPayload } from "@meatspace/shared";
import { z } from "zod";
import { originOf } from "../agents/off-machine";
import type { Arrival, SpaceState } from "../handover/state";

/** What the agent runtime records: an event, or a streamed chunk of an agent message or thought. */
export type ActivityInput =
  | ActivityPayload
  | { type: "chunk"; role: "agent" | "thought"; messageId?: string | null; text: string };

/** The one function the agent runtime records activity through. It never throws. */
export type RecordActivity = (sessionId: string, input: ActivityInput) => void;

/** One of the numbered events a session's agent sends (see ../agents/holder). */
export type EventRef = { holder: string; n: number };

/** Longest summary of a tool's input or output, or a question's answer. */
const MAX_SUMMARY = 2000;

/** `value` as text (JSON unless it's a string), cut to MAX_SUMMARY characters. */
export function summarize(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY)}…` : text;
}

/** Session ids become file names, so only plain ones (Claude's are UUIDs). */
/** In the log's folder: the position reached when logs were last dropped. */
const POS = "pos";
export const SESSION_ID = /^[A-Za-z0-9_-]+$/;
const EXT = ".jsonl";

/** At most `limit` of the events, from the start or (`latest`) the end. */
const page = <T>(events: T[], limit: number, latest: boolean) =>
  latest ? events.slice(Math.max(0, events.length - limit)) : events.slice(0, limit);

/**
 * The durable activity log: one append-only JSONL file per session, `<config>/log/<id>.jsonl`,
 * each line one ActivityEvent. This class is its only writer. Every event gets the next `seq` of
 * its session and the next `pos` of the whole log, both carried on across restarts. Chunks are
 * held until their message is complete (anything else for the session, or a chunk of another
 * message), then written whole.
 *
 * What one event of an agent's led to is written at once (see `handling`), and each of its lines names the event; an
 * event whose lines aren't all there, as the write was cut off, counts as not logged.
 */
export class ActivityLog {
  private readonly dir: string;
  /** The last seq written per session. */
  private readonly seqs = new Map<string, number>();
  /** The last pos written, overall and per session. */
  private pos = 0;
  private readonly lastPos = new Map<string, number>();
  /** When the log starts, if there's anything in it. */
  private start?: string;
  /** Sessions whose file may end in half a line (after a failed write or a crash): the next write starts a fresh one. */
  private readonly torn = new Set<string>();
  private readonly open = new Map<
    string,
    { role: "agent" | "thought"; messageId?: string | null; text: string; event?: EventRef | undefined }
  >();
  /** The event being handled in a session, and its lines so far. */
  private readonly groups = new Map<string, { event: EventRef; lines: ActivityEvent[] }>();

  constructor(dataDir: string) {
    this.dir = join(dataDir, "log");
    // Owner-only, like sessions.json: it holds the chats.
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const high = join(this.dir, POS);
    if (existsSync(high)) this.pos = Number(readFileSync(high, "utf8")) || 0;
    for (const id of this.sessions()) {
      const events = this.events(id);
      this.seqs.set(id, events.at(-1)?.seq ?? 0);
      for (const e of events) this.pos = Math.max(this.pos, e.pos);
      const first = events[0]?.ts;
      if (first && first < (this.start ?? "~")) this.start = first;
      this.lastPos.set(id, Math.max(0, ...events.map((e) => e.pos)));
      const text = readFileSync(this.file(id), "utf8");
      if (text && !text.endsWith("\n")) this.torn.add(id);
    }
  }

  /** Records `input`. A failed write goes to stderr rather than being thrown: the log mustn't stop the agents. */
  readonly record: RecordActivity = (sessionId, input) =>
    void this.safely(sessionId, () => this.take(sessionId, input));

  /** Runs `handle`, writing all that it records for the session at once, as coming from `event`. False if that failed. */
  readonly handling = (sessionId: string, event: EventRef, handle: () => void): boolean => {
    const lines: ActivityEvent[] = [];
    let written = true;
    this.groups.set(sessionId, { event, lines });
    try {
      handle();
    } finally {
      this.groups.delete(sessionId);
      // All of an event's lines but the last say that there's more of it.
      const marked = lines.map((line, i) =>
        line.event && line.event.n === lines[i + 1]?.event?.n
          ? { ...line, event: { ...line.event, more: true as const } }
          : line,
      );
      if (marked.length) written = this.safely(sessionId, () => this.append(sessionId, marked));
    }
    return written;
  };

  /** Whether a message of the session's is held until it's complete. */
  readonly messageOpen = (sessionId: string): boolean => this.open.has(sessionId);

  /** Writes every held message before the server exits, but not those of the agents that go on: theirs comes again, whole. */
  flushAll(goesOn: (sessionId: string) => boolean = () => false) {
    for (const id of [...this.open.keys()]) if (!goesOn(id)) this.safely(id, () => this.flush(id));
  }

  /** Whether the session has any events. */
  has(sessionId: string): boolean {
    return this.groups.get(sessionId)?.lines.length
      ? true
      : SESSION_ID.test(sessionId) && existsSync(this.file(sessionId));
  }

  /** The pos of the last event written: the session's, or the whole log's without one (0 if none). */
  last(sessionId?: string): number {
    return sessionId === undefined ? this.pos : (this.lastPos.get(sessionId) ?? 0);
  }

  /** The time of the log's first event, if there is one. */
  first(): string | undefined {
    return this.start;
  }

  /**
   * One session's events after seq `after` (and before `before`), at most `limit`: the first ones,
   * or with `latest` the last.
   */
  read(sessionId: string, after: number, limit: number, latest = false, before = Infinity): ActivityPage {
    const events = page(
      this.events(sessionId).filter((e) => e.seq > after && e.seq < before),
      limit,
      latest,
    );
    return { events, next: events.at(-1)?.seq ?? after };
  }

  /**
   * Every session's events (or only those of `only`) after pos `after` (and before `before`), in
   * the order they were written, at most `limit` (the last ones with `latest`).
   */
  feed(after: number, limit: number, latest = false, only?: ReadonlySet<string>, before = Infinity): ActivityPage {
    const events = page(
      this.sessions()
        .filter((id) => !only || only.has(id))
        .flatMap((id) => this.events(id).filter((e) => e.pos > after && e.pos < before))
        .sort((a, b) => a.pos - b.pos),
      limit,
      latest,
    );
    return { events, next: events.at(-1)?.pos ?? after };
  }

  private safely(sessionId: string, write: () => void): boolean {
    try {
      write();
      return true;
    } catch (e) {
      this.torn.add(sessionId);
      console.error(`activity log: can't write for session ${JSON.stringify(sessionId)}:`, e);
      return false;
    }
  }

  private take(sessionId: string, input: ActivityInput) {
    if (input.type !== "chunk") {
      this.flush(sessionId);
      return this.write(sessionId, input);
    }
    const open = this.open.get(sessionId);
    if (open && open.role === input.role && (open.messageId ?? null) === (input.messageId ?? null)) {
      open.text += input.text;
      open.event = this.groups.get(sessionId)?.event;
      return;
    }
    this.flush(sessionId);
    const event = this.groups.get(sessionId)?.event;
    this.open.set(sessionId, { role: input.role, messageId: input.messageId, text: input.text, event });
  }

  private flush(sessionId: string) {
    const open = this.open.get(sessionId);
    if (!open) return;
    this.open.delete(sessionId);
    // The event of its last chunk, whichever one shows that it's complete.
    this.write(sessionId, { type: "message", role: open.role, text: open.text }, open.event);
  }

  private write(sessionId: string, payload: ActivityPayload, from?: EventRef) {
    this.file(sessionId);
    const group = this.groups.get(sessionId);
    const event = payload.type === "message" ? from : group?.event;
    const line: ActivityEvent = {
      v: ACTIVITY_VERSION,
      sessionId,
      seq: (this.seqs.get(sessionId) ?? 0) + 1,
      pos: this.pos + 1,
      ts: new Date().toISOString(),
      ...(event && { event }),
      ...payload,
    };
    if (group) group.lines.push(line);
    else this.append(sessionId, [line]);
    this.seqs.set(sessionId, line.seq);
    this.pos = line.pos;
    this.lastPos.set(sessionId, line.pos);
    this.start ??= line.ts;
  }

  private append(sessionId: string, lines: ActivityEvent[]) {
    const text = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
    appendFileSync(this.file(sessionId), `${this.torn.has(sessionId) ? "\n" : ""}${text}`, { mode: 0o600 });
    this.torn.delete(sessionId);
  }

  /** The ids that have a log: sessions, and tasks as `task-<id>`. */
  sessions(): string[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(EXT) && SESSION_ID.test(f.slice(0, -EXT.length)))
      .map((f) => f.slice(0, -EXT.length));
  }

  /** A session's events in order; lines that don't parse (half-written ones) are skipped, as are an event's that has more to come and doesn't. */
  events(sessionId: string): ActivityEvent[] {
    const file = this.file(sessionId);
    const written = existsSync(file) ? wholeEvents(readFileSync(file, "utf8").split("\n").flatMap(parsed)) : [];
    return [...written, ...(this.groups.get(sessionId)?.lines ?? [])];
  }

  /** Who on another machine a session was last (see originOf), or else was started as, if its log says one. */
  originOf(sessionId: string): string | undefined {
    // Each of the two is a record of the session, so one that names no host has it on `local`. A task's log has neither.
    const origins = this.events(sessionId).flatMap((e) =>
      e.type === "session_created" || e.type === "session_ended" ? (originOf(e) ?? []) : [],
    );
    return origins.at(-1);
  }

  private file(sessionId: string) {
    if (!SESSION_ID.test(sessionId)) throw new Error(`bad session id: ${sessionId}`);
    return join(this.dir, `${sessionId}${EXT}`);
  }

  /**
   * See handover/state.ts: the logs, whole. A position counts across one Meatspace's whole log, so what arrives is
   * numbered again, after what's here, in the order it was written.
   */
  handover(): SpaceState<Record<string, ActivityEvent[]>> {
    return {
      schema: z.record(z.string(), z.array(ActivityEvent)),
      export: ({ logs }) =>
        Object.fromEntries(
          [...logs].flatMap((id) => (SESSION_ID.test(id) && this.has(id) ? [[id, this.events(id)]] : [])),
        ),
      import: (part, { spaces, logs, origin }) => {
        const arriving = Object.entries(part)
          .filter(([id]) => logs.has(id) && !this.has(id))
          .flatMap(([id, events]) => events.map((e) => ({ ...arrived(e, spaces, origin), sessionId: id })))
          .sort((a, b) => a.pos - b.pos)
          .map((e, i) => ({ ...e, pos: this.pos + i + 1 }));
        for (const id of new Set(arriving.map((e) => e.sessionId))) {
          const events = arriving.filter((e) => e.sessionId === id);
          const file = this.file(id);
          writeFileSync(`${file}.tmp`, events.map((e) => `${JSON.stringify(e)}\n`).join(""), { mode: 0o600 });
          renameSync(`${file}.tmp`, file);
          this.seqs.set(id, events.at(-1)?.seq ?? 0);
          this.lastPos.set(id, events.at(-1)?.pos ?? 0);
          const first = events[0]?.ts;
          if (first && first < (this.start ?? "~")) this.start = first;
        }
        this.pos += arriving.length;
      },
      drop: ({ logs }) => {
        // Positions never go back, though the files that had the highest go: cursors are kept at them.
        writeFileSync(join(this.dir, POS), String(this.pos), { mode: 0o600 });
        for (const id of logs) {
          if (!SESSION_ID.test(id)) continue;
          rmSync(this.file(id), { force: true });
          this.seqs.delete(id);
          this.lastPos.delete(id);
          this.open.delete(id);
        }
      },
    };
  }
}

/** An event of a handed space's log as it's kept here: its agent is on this machine now, and others' words are theirs. */
function arrived(e: ActivityEvent, spaces: ReadonlySet<string>, origin: Arrival["origin"]): ActivityEvent {
  if (e.type === "session_created" || e.type === "session_ended") {
    const { host: _, spaceId, ...rest } = e;
    return spaceId && spaces.has(spaceId) ? { ...rest, spaceId } : rest;
  }
  if (e.type === "task_run_ended" && e.fromHost) return { ...e, fromHost: origin(e.fromHost, undefined) };
  if (e.type === "steer_sent" && e.about?.fromHost)
    return { ...e, about: { ...e.about, fromHost: origin(e.about.fromHost, undefined) } };
  return e;
}

function parsed(line: string): ActivityEvent[] {
  if (!line) return [];
  try {
    const event = ActivityEvent.safeParse(JSON.parse(line));
    return event.success ? [event.data] : [];
  } catch {
    return [];
  }
}

/** Without the lines of an event whose last one isn't there. */
function wholeEvents(lines: ActivityEvent[]): ActivityEvent[] {
  const whole: ActivityEvent[] = [];
  let part: ActivityEvent[] = [];
  for (const line of lines) {
    const { event } = line;
    const before = part.at(-1);
    // Handled again after the write was cut off, an event's lines take the same seqs again.
    const goesOn =
      before?.event?.n === event?.n && before?.event?.holder === event?.holder && line.seq > (before?.seq ?? 0);
    if (!goesOn) part = [];
    part.push(line);
    if (event?.more) continue;
    whole.push(...part);
    part = [];
  }
  return whole;
}
