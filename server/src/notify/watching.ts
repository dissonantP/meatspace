/** Which spaces someone is looking at right now: each open App showing a space holds a watch on it. */
export class Watching {
  private readonly watches = new Map<string, number>();
  private readonly enders = new Set<() => void>();

  /** Watches `spaceId` until `closed` settles or every watch ends (`endAll`). */
  async watch(spaceId: string, closed: Promise<void>) {
    this.watches.set(spaceId, (this.watches.get(spaceId) ?? 0) + 1);
    let end = () => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    this.enders.add(end);
    try {
      await Promise.race([closed, ended]);
    } finally {
      this.enders.delete(end);
      const left = (this.watches.get(spaceId) ?? 0) - 1;
      if (left > 0) this.watches.set(spaceId, left);
      else this.watches.delete(spaceId);
    }
  }

  has(spaceId: string): boolean {
    return this.watches.has(spaceId);
  }

  /** Ends every watch (on logout: cookies are stateless, so it can't tell whose they were). */
  endAll() {
    for (const end of this.enders) end();
  }
}
