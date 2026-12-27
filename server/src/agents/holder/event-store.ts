import type { SessionEvent, SessionHappening } from "./protocol";

const MB = 1024 * 1024;

/** How much of what a server was given but hasn't confirmed is kept. */
const MAX_DELIVERED = 32 * MB;

type Held = { event: SessionEvent; bytes: number; delivered: boolean };
/** `dropped`: the last event dropped without being confirmed. */
type SessionEvents = { n: number; held: Held[]; bytes: number; dropped?: number };

/** Each session's events, numbered, from the first one the server hasn't confirmed. In memory only: they're the chats. */
export class EventStore {
  private readonly sessions = new Map<string, SessionEvents>();
  private bytes = 0;
  private undeliveredBytes = 0;
  /** The next size worth a line in the program's log, so the most ever held is known. */
  private next = MB;

  constructor(
    private readonly note: (line: string) => void = console.log,
    private readonly maxDelivered = MAX_DELIVERED,
  ) {}

  /** `delivered`: a server gets it now. */
  add(session: string, adapter: string, happening: SessionHappening, delivered: boolean): SessionEvent {
    const s = this.of(session);
    const event = { ...happening, session, adapter, n: ++s.n };
    const bytes = Buffer.byteLength(JSON.stringify(event));
    s.held.push({ event, bytes, delivered });
    s.bytes += bytes;
    this.bytes += bytes;
    if (!delivered) this.undeliveredBytes += bytes;
    if (this.bytes - this.undeliveredBytes > this.maxDelivered) this.dropDelivered();
    if (this.bytes >= this.next) this.peak();
    return event;
  }

  /** Lets go of the session's events up to `n`. */
  confirm(session: string, n: number) {
    const s = this.sessions.get(session);
    if (!s) return;
    const kept = s.held.findIndex(({ event }) => event.n > n);
    for (const held of s.held.splice(0, kept < 0 ? s.held.length : kept)) this.forget(s, held);
  }

  /** The last number given out in the session, 0 if none was. */
  last(session: string): number {
    return this.sessions.get(session)?.n ?? 0;
  }

  /** The last of the session's events that was dropped for the size of all, if any was: only its server's log has it. */
  dropped(session: string): number | undefined {
    return this.sessions.get(session)?.dropped;
  }

  /** Every event held, for a server that attaches, which counts as given it. */
  deliverAll(): SessionEvent[] {
    this.undeliveredBytes = 0;
    return [...this.sessions.values()].flatMap(({ held }) =>
      held.map((h) => {
        h.delivered = true;
        return h.event;
      }),
    );
  }

  /** How much is held that no server was given yet, as the JSON it would be sent as. */
  get undelivered(): number {
    return this.undeliveredBytes;
  }

  /** How much is held, as the JSON it would be sent as. */
  size(): { bytes: number; events: number } {
    return { bytes: this.bytes, events: [...this.sessions.values()].reduce((sum, { held }) => sum + held.length, 0) };
  }

  /**
   * Lets go of updates a server was given, the largest session's oldest first, down to half the limit: a long turn isn't confirmed for long, and
   * what's missing of one is in the server's log. What isn't an update is small, and stays.
   */
  private dropDelivered() {
    const largest = [...this.sessions.values()].sort((a, b) => b.bytes - a.bytes);
    for (const s of largest) {
      let excess = this.bytes - this.undeliveredBytes - this.maxDelivered / 2;
      if (excess <= 0) return;
      s.held = s.held.filter((held) => {
        if (excess <= 0 || !held.delivered || held.event.type !== "update") return true;
        excess -= held.bytes;
        s.dropped = held.event.n;
        this.forget(s, held);
        return false;
      });
    }
  }

  private forget(s: SessionEvents, { bytes, delivered }: Held) {
    s.bytes -= bytes;
    this.bytes -= bytes;
    if (!delivered) this.undeliveredBytes -= bytes;
  }

  private peak() {
    while (this.next <= this.bytes) this.next *= 2;
    const mb = (bytes: number) => (bytes / MB).toFixed(1);
    const most = Math.max(...[...this.sessions.values()].map((s) => s.bytes));
    this.note(
      `agents: ${mb(this.bytes)} MB of events held (${this.size().events}), the most so far; ${mb(most)} MB are one session's`,
    );
  }

  private of(session: string): SessionEvents {
    let s = this.sessions.get(session);
    if (!s) {
      s = { n: 0, held: [], bytes: 0 };
      this.sessions.set(session, s);
    }
    return s;
  }
}
