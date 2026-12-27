import type { SessionEvent, SessionHappening } from "./protocol";

const MB = 1024 * 1024;

type Held = { event: SessionEvent; bytes: number };
type SessionEvents = { n: number; held: Held[]; bytes: number };

/** Each session's events, numbered, from the first one the server hasn't confirmed. In memory only: they're the chats. */
export class EventStore {
  private readonly sessions = new Map<string, SessionEvents>();
  private bytes = 0;
  /** The next size worth a line in the server's log, so the most ever held is known. */
  private next = MB;

  constructor(private readonly note: (line: string) => void = console.log) {}

  add(session: string, adapter: string, happening: SessionHappening): SessionEvent {
    const s = this.of(session);
    const event = { ...happening, session, adapter, n: ++s.n };
    const bytes = Buffer.byteLength(JSON.stringify(event));
    s.held.push({ event, bytes });
    s.bytes += bytes;
    this.bytes += bytes;
    if (this.bytes >= this.next) this.peak();
    return event;
  }

  /** Lets go of the session's events up to `n`. */
  confirm(session: string, n: number) {
    const s = this.sessions.get(session);
    if (!s) return;
    const kept = s.held.findIndex(({ event }) => event.n > n);
    for (const { bytes } of s.held.splice(0, kept < 0 ? s.held.length : kept)) {
      s.bytes -= bytes;
      this.bytes -= bytes;
    }
  }

  /** The last number given out in the session, 0 if none was. */
  last(session: string): number {
    return this.sessions.get(session)?.n ?? 0;
  }

  unconfirmed(): SessionEvent[] {
    return [...this.sessions.values()].flatMap(({ held }) => held.map(({ event }) => event));
  }

  /** How much is held, as the JSON it would be sent as. */
  size(): { bytes: number; events: number } {
    return { bytes: this.bytes, events: [...this.sessions.values()].reduce((sum, { held }) => sum + held.length, 0) };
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
