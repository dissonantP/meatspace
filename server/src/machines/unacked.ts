/**
 * The end of a byte stream that the other side hasn't said it has, so it can be sent again on a new connection.
 * Offsets count from the stream's start.
 */
export class Unacked {
  private chunks: Uint8Array[] = [];
  /** Where what's kept starts, and where the stream ends so far. */
  private from = 0;
  end = 0;

  get size() {
    return this.end - this.from;
  }

  push(chunk: Uint8Array) {
    this.chunks.push(chunk);
    this.end += chunk.length;
  }

  /** The other side has everything before `offset`. */
  ack(offset: number) {
    this.check(offset);
    while (this.chunks[0] && this.from + this.chunks[0].length <= offset)
      this.from += (this.chunks.shift() as Uint8Array).length;
  }

  /** Everything from `offset` on. */
  since(offset: number): Uint8Array[] {
    this.check(offset);
    let at = this.from;
    return this.chunks.flatMap((chunk) => {
      const skip = Math.max(0, offset - at);
      at += chunk.length;
      return skip < chunk.length ? [chunk.subarray(skip)] : [];
    });
  }

  private check(offset: number) {
    if (!Number.isInteger(offset) || offset < this.from || offset > this.end)
      throw new RangeError(`offset ${offset} isn't between ${this.from} and ${this.end}`);
  }
}

/** Each side stops taking more from its own end while this much is waiting for the other side. */
export const MOST_UNACKED = 8 * 1024 * 1024;
/** How much one side takes in before it says so. */
export const ACK_EVERY = 512 * 1024;
