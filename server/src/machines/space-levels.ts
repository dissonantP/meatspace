import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MachineLevel } from "@meatspace/shared";
import { z } from "zod";
import { hostOf } from "../agents/off-machine";
import { writeJsonFile } from "../json-file";
import type { SpaceStore } from "../spaces/store";

const Entry = z.object({
  space: z.string(),
  host: z.string(),
  level: MachineLevel,
  /** The space isn't on the machine any more, so this only counts where it allows less than the machine's level. */
  left: z.boolean().optional(),
});
type Entry = z.infer<typeof Entry>;

/**
 * The levels the user gave single spaces, each for the machine the space was on then, kept in `<data>/space-levels.json`
 * apart from the spaces' settings: nothing that makes, changes or moves a space can write one. An entry outlives its
 * space, so that what was said there is still treated by it.
 */
export class SpaceLevels {
  private readonly file: string;
  private entries: Entry[];
  private readonly listeners = new Set<(host: string) => void>();

  /** `isAt`: whether there's such a space and it's set to that machine. */
  constructor(
    dataDir: string,
    private readonly isAt: (space: string, host: string) => boolean,
  ) {
    this.file = join(dataDir, "space-levels.json");
    // One that can't be read stops the server: read as empty, it would loosen the spaces that are stricter.
    this.entries = existsSync(this.file) ? z.array(Entry).parse(JSON.parse(readFileSync(this.file, "utf8"))) : [];
    this.leave();
  }

  /** Calls `listener` with the machine of every level that changes. */
  onChange(listener: (host: string) => void) {
    this.listeners.add(listener);
  }

  /** The space's own level on `host`, also after it left it (`left`). */
  get(space: string, host: string): Pick<Entry, "level" | "left"> | undefined {
    const entry = this.entries.find((e) => e.space === space && e.host === host);
    return entry && { level: entry.level, left: entry.left || !this.isAt(space, host) };
  }

  list(): readonly Entry[] {
    return this.entries;
  }

  /** Gives the space, which is on `host`, a level of its own, or with none takes it back. */
  set(space: string, host: string, level: MachineLevel | undefined) {
    const rest = this.entries.filter((e) => e.space !== space || e.host !== host);
    this.save(level ? [...rest, { space, host, level }] : rest, [host]);
  }

  /**
   * Notes which spaces aren't on their entry's machine any more: `gone` ones, moved ones, and all on a `removed`
   * machine, so that one added again under its name gives nothing back.
   */
  leave({ gone, removed }: { gone?: Set<string>; removed?: string } = {}) {
    const hosts: string[] = [];
    const entries = this.entries.map((e) => {
      if (e.left || (e.host !== removed && !gone?.has(e.space) && this.isAt(e.space, e.host))) return e;
      hosts.push(e.host);
      return { ...e, left: true };
    });
    if (hosts.length) this.save(entries, hosts);
  }

  private save(entries: Entry[], hosts: string[]) {
    this.entries = entries;
    writeJsonFile(this.file, entries);
    for (const host of new Set(hosts)) for (const listener of this.listeners) listener(host);
  }
}

/** The levels of `spaces`, kept in step as they're moved and deleted. */
export function spaceLevelsOf(dataDir: string, spaces: SpaceStore) {
  const levels = new SpaceLevels(
    dataDir,
    (space, host) => spaces.has(space) && hostOf(spaces.get(space).settings) === host,
  );
  spaces.onPlaced(() => levels.leave());
  spaces.onDelete((gone) => levels.leave({ gone }));
  return levels;
}
