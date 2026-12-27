import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BriefingCursor } from "@meatspace/shared";
import { z } from "zod";
import { writeJsonFile } from "../json-file";
import { Closed } from "./closures";

/** One session's change in a chunk: a briefing's `Change` without the session or its news, which the summary holds. */
export const ChangeSummary = z.object({
  sessionId: z.string(),
  place: z.array(z.string()),
  turns: z.number(),
  failed: z.array(z.string()),
  crashed: z.array(z.string()),
  crashedMidTurn: z.number(),
  waiting: z.array(z.string()),
  reportedTo: z.array(z.string()),
});
export type ChangeSummary = z.infer<typeof ChangeSummary>;

/**
 * What happened in a space and under it between two log positions (`from` excluded, `to` included),
 * written once: the space's own agents' news plus its child spaces' chunks of the same stretch.
 * Readers with different cursors each take the whole chunks that end after theirs.
 */
export const Chunk = z.object({
  from: z.number(),
  to: z.number(),
  at: z.string(),
  /** The summary; none when the stretch left nothing to summarize, or `error` says why. */
  text: z.string().optional(),
  error: z.string().optional(),
  changes: z.array(ChangeSummary),
  /** Spaces and sessions that closed in the stretch. */
  closed: z.array(Closed).optional(),
  /** The other machines whose agents' words are in it. */
  hosts: z.array(z.string()).optional(),
});
export type Chunk = z.infer<typeof Chunk>;

/** A space's roll-up: where it has been cut to, and the chunks cut so far. */
const Rollup = z.object({ cut: BriefingCursor, chunks: z.array(Chunk) });
export type Rollup = z.infer<typeof Rollup>;

/** The roll-ups of spaces, kept in `<data>/rollups.json`. */
export class Rollups {
  private readonly file: string;
  private rollups: Record<string, Rollup>;

  constructor(dataDir: string) {
    this.file = join(dataDir, "rollups.json");
    this.rollups = existsSync(this.file)
      ? z.record(z.string(), Rollup).parse(JSON.parse(readFileSync(this.file, "utf8")))
      : {};
  }

  get(spaceId: string): Rollup | undefined {
    return this.rollups[spaceId];
  }

  set(spaceId: string, rollup: Rollup) {
    this.rollups = { ...this.rollups, [spaceId]: rollup };
    writeJsonFile(this.file, this.rollups);
  }

  /** Drops the roll-ups of spaces that are gone, and each space's chunks that `readFloor(space)` says every reader is past. */
  prune(exists: (spaceId: string) => boolean, readFloor: (spaceId: string) => number) {
    const kept = Object.entries(this.rollups).flatMap(([id, r]) => {
      if (!exists(id)) return [];
      const floor = readFloor(id);
      return [[id, { ...r, chunks: r.chunks.filter((c) => c.to > floor) }] as const];
    });
    const next = Object.fromEntries(kept);
    if (JSON.stringify(next) === JSON.stringify(this.rollups)) return;
    this.rollups = next;
    writeJsonFile(this.file, this.rollups);
  }
}
