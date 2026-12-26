import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ACTIVITY_VERSION, ActivityEvent, type ActivityPage, type ActivityPayload } from "@meatspace/shared";

/** What the agent runtime records: an event, or a streamed chunk of an agent message or thought. */
export type ActivityInput =
  | ActivityPayload
  | { type: "chunk"; role: "agent" | "thought"; messageId?: string | null; text: string };

/** The one function the agent runtime records activity through. It never throws. */
export type RecordActivity = (sessionId: string, input: ActivityInput) => void;

/** Longest summary of a tool's input or output, or a question's answer. */
const MAX_SUMMARY = 2000;

/** `value` as text (JSON unless it's a string), cut to MAX_SUMMARY characters. */
export function summarize(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY)}…` : text;
}

/** Session ids become file names, so only plain ones (Claude's are UUIDs). */
const SESSION_ID = /^[A-Za-z0-9_-]+$/;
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
  private readonly open = new Map<string, { role: "agent" | "thought"; messageId?: string | null; text: string }>();

  constructor(dataDir: string) {
    this.dir = join(dataDir, "log");
    // Owner-only, like sessions.json: it holds the chats.
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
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
  readonly record: RecordActivity = (sessionId, input) => this.safely(sessionId, () => this.take(sessionId, input));

  /** Writes every held message, e.g. before the server exits. */
  flushAll() {
    for (const id of [...this.open.keys()]) this.safely(id, () => this.flush(id));
  }

  /** Whether the session has any events. */
  has(sessionId: string): boolean {
    return SESSION_ID.test(sessionId) && existsSync(this.file(sessionId));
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

  private safely(sessionId: string, write: () => void) {
    try {
      write();
    } catch (e) {
      this.torn.add(sessionId);
      console.error(`activity log: can't write for session ${JSON.stringify(sessionId)}:`, e);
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
      return;
    }
    this.flush(sessionId);
    this.open.set(sessionId, { role: input.role, messageId: input.messageId, text: input.text });
  }

  private flush(sessionId: string) {
    const open = this.open.get(sessionId);
    if (!open) return;
    this.open.delete(sessionId);
    this.write(sessionId, { type: "message", role: open.role, text: open.text });
  }

  private write(sessionId: string, payload: ActivityPayload) {
    const file = this.file(sessionId);
    const seq = (this.seqs.get(sessionId) ?? 0) + 1;
    const pos = this.pos + 1;
    const event: ActivityEvent = { v: ACTIVITY_VERSION, sessionId, seq, pos, ts: new Date().toISOString(), ...payload };
    appendFileSync(file, `${this.torn.has(sessionId) ? "\n" : ""}${JSON.stringify(event)}\n`, { mode: 0o600 });
    this.torn.delete(sessionId);
    this.seqs.set(sessionId, seq);
    this.pos = pos;
    this.lastPos.set(sessionId, pos);
    this.start ??= event.ts;
  }

  /** The ids that have a log: sessions, and tasks as `task-<id>`. */
  sessions(): string[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(EXT) && SESSION_ID.test(f.slice(0, -EXT.length)))
      .map((f) => f.slice(0, -EXT.length));
  }

  /** A session's events in order; lines that don't parse (half-written ones) are skipped. */
  events(sessionId: string): ActivityEvent[] {
    const file = this.file(sessionId);
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line) => {
        if (!line) return [];
        try {
          const parsed = ActivityEvent.safeParse(JSON.parse(line));
          return parsed.success ? [parsed.data] : [];
        } catch {
          return [];
        }
      });
  }

  private file(sessionId: string) {
    if (!SESSION_ID.test(sessionId)) throw new Error(`bad session id: ${sessionId}`);
    return join(this.dir, `${sessionId}${EXT}`);
  }
}
