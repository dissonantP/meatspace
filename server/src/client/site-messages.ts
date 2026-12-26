import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeJsonFile } from "../json-file";
import { MESSAGES_AT_ONCE, SiteMessage } from "../machines/sites-api";

/** How many wait at most, and how long they may be together: a page could have a handler send without end. */
const MOST_WAITING = 200;
const MOST_CHARS = 5_000_000;

const Kept = z.object({ last: z.number().int(), waiting: z.array(SiteMessage) });

/** What `file` has, if it's there; one that can't be read is as good as none, rather than the end of the client and its agents. */
export function readKept<T>(file: string, schema: z.ZodType<T>, log: (line: string) => void): T | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return schema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    log(`${file} can't be read, so it's left out`);
    return undefined;
  }
}

/** What Sites' handlers have to say to their spaces' agents, kept in `<client's folder>/messages.json` until the server has it. */
export class SiteMessages {
  private readonly file: string;
  private kept: z.infer<typeof Kept> = { last: 0, waiting: [] };
  private readonly waiters = new Set<() => void>();

  constructor(dir: string, log: (line: string) => void) {
    this.file = join(dir, "messages.json");
    this.kept = readKept(this.file, Kept, log) ?? this.kept;
  }

  /** Kept once it returns; fails if it can't be. */
  add(space: string, text: string) {
    const { waiting } = this.kept;
    const chars = waiting.reduce((n, m) => n + m.text.length, text.length);
    if (waiting.length >= MOST_WAITING || chars > MOST_CHARS)
      throw new Error("too many messages are waiting for Meatspace: try again later");
    const n = this.kept.last + 1;
    this.save({ last: n, waiting: [...waiting, SiteMessage.parse({ n, id: randomUUID(), space, text })] });
    for (const tell of this.waiters) tell();
  }

  /** Those after the one numbered `n`, some at a time: at once, or once there is one; none if `signal` aborts first. */
  async after(n: number, signal: AbortSignal): Promise<SiteMessage[]> {
    for (;;) {
      const found = this.kept.waiting.filter((m) => m.n > n).slice(0, MESSAGES_AT_ONCE);
      if (found.length || signal.aborted) return found;
      await new Promise<void>((resolve) => {
        const done = () => {
          this.waiters.delete(done);
          signal.removeEventListener("abort", done);
          resolve();
        };
        this.waiters.add(done);
        signal.addEventListener("abort", done);
      });
    }
  }

  taken(id: string) {
    const waiting = this.kept.waiting.filter((m) => m.id !== id);
    if (waiting.length < this.kept.waiting.length) this.save({ ...this.kept, waiting });
  }

  /** They were for a server this machine isn't any more. */
  clear() {
    this.kept = { last: this.kept.last, waiting: [] };
    rmSync(this.file, { force: true });
  }

  private save(kept: z.infer<typeof Kept>) {
    writeJsonFile(this.file, kept);
    this.kept = kept;
  }
}
