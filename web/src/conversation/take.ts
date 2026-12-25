import { type Cutting, cutAt } from "./cuts";

const RATE = 16_000;
/** Once the rest is back, an earlier piece still out has stalled: the server takes them in turn. */
export const STALLED_MS = 5000;
/** Chosen by measuring: see task 429 */
export const CUTTING: Cutting = { min: 16, pause: 0.3, max: 25 };

/** Speech as text, with what the server says about recognizing it. */
export type Transcript = { text: string; ms?: number; loading?: boolean; pieces?: number };
type Transcribe = (pcm: Int16Array) => Promise<Transcript>;

/**
 * The speech of one message or answer, over interruptions. What's heard while recording is cut into
 * pieces and recognized as you talk; the recording itself is kept, and recognized whole if anything
 * about the pieces went wrong. Nothing is stored beyond this.
 */
export class Take {
  private parts: Int16Array[] = [];
  /** Heard and not yet cut off into a piece. */
  private tail = new Int16Array(RATE * CUTTING.max);
  private held = 0;
  /** Heard since the last stretch of the recording was kept. */
  private heard = 0;
  /** Each piece's text, or undefined if it failed. Gone once they can't be relied on. */
  private pieces?: Promise<Transcript | undefined>[] = [];
  private dropped = false;

  constructor(private readonly transcribe: Transcribe) {}

  /** Samples as they're recorded. */
  hear(samples: Int16Array) {
    if (this.dropped || !this.pieces) return;
    this.heard += samples.length;
    if (this.held + samples.length > this.tail.length) {
      const larger = new Int16Array((this.held + samples.length) * 2);
      larger.set(this.tail.subarray(0, this.held));
      this.tail = larger;
    }
    this.tail.set(samples, this.held);
    this.held += samples.length;
    for (;;) {
      const at = cutAt(this.tail.subarray(0, this.held), CUTTING);
      if (at === undefined) return;
      this.pieces.push(this.transcribe(this.tail.slice(0, at)).catch(() => undefined));
      this.tail.copyWithin(0, at, this.held);
      this.held -= at;
    }
  }

  /** A finished stretch of the recording. */
  keep(part: Int16Array) {
    this.parts.push(part);
    // What was heard must be what was recorded, give or take the ends.
    if (Math.abs(this.heard - part.length) > RATE / 2) this.pieces = undefined;
    this.heard = 0;
  }

  /** How much was recorded. */
  get length() {
    return this.parts.reduce((n, p) => n + p.length, 0);
  }

  /** This speech with `later` after it, as one. */
  followedBy(later: Take): Take {
    if (!later.length) return this;
    if (!this.length) return later;
    const both = new Take(this.transcribe);
    both.parts = [...this.parts, ...later.parts];
    both.pieces = undefined;
    return both;
  }

  /** Thrown away: nothing more of it is recognized. */
  drop() {
    this.dropped = true;
  }

  async text(): Promise<Transcript> {
    const pieces = this.pieces;
    // Only tried once: after a failure the whole recording goes.
    this.pieces = undefined;
    if (!pieces?.length) return this.transcribe(this.whole());
    const last = await this.transcribe(this.tail.slice(0, this.held));
    const stalled = new Promise<undefined>((resolve) => void setTimeout(resolve, STALLED_MS));
    const before = await Promise.race([Promise.all(pieces), stalled]);
    if (!before?.every((p) => p !== undefined)) return this.transcribe(this.whole());
    const said = [...before, last].map((p) => p.text.trim()).filter(Boolean);
    return { ...last, text: said.join(" "), pieces: before.length };
  }

  private whole(): Int16Array {
    const all = new Int16Array(this.length);
    let at = 0;
    for (const part of this.parts) {
      all.set(part, at);
      at += part.length;
    }
    return all;
  }
}
