import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { SpaceState } from "../handover/state";
import { writeJsonFile } from "../json-file";

const Uses = z.record(z.string(), z.array(z.string()));

/** One workflow a space has used. */
export type Use = { spaceId: string; flowId: string };

/**
 * The workflows each space has used (run, fetched by its agent, or made there), in
 * `<data>/flow-uses.json`. Schedules aren't kept here: a space's are read from its tasks.
 */
export class FlowUses {
  private readonly file: string;
  private bySpace: z.infer<typeof Uses>;

  constructor(dataDir: string, name = "flow-uses.json") {
    this.file = join(dataDir, name);
    this.bySpace = existsSync(this.file) ? Uses.parse(JSON.parse(readFileSync(this.file, "utf8"))) : {};
  }

  /** Whether nothing was ever written: uses from before the record was kept are still to be filled in. */
  get isNew(): boolean {
    return !existsSync(this.file);
  }

  of(spaceId: string): readonly string[] {
    return this.bySpace[spaceId] ?? [];
  }

  add(spaceId: string, flowId: string) {
    if (this.put(spaceId, flowId)) this.save();
  }

  /** Records many at once, and writes the file even with none, so it isn't filled in again. */
  fill(uses: readonly Use[]) {
    for (const { spaceId, flowId } of uses) this.put(spaceId, flowId);
    this.save();
  }

  remove(spaceId: string, flowId: string) {
    if (!this.of(spaceId).includes(flowId)) return;
    this.bySpace = { ...this.bySpace, [spaceId]: this.of(spaceId).filter((id) => id !== flowId) };
    this.save();
  }

  /** A deleted workflow's uses go, so a new one that gets its id doesn't inherit them. */
  forget(flowId: string) {
    for (const spaceId of Object.keys(this.bySpace)) this.remove(spaceId, flowId);
  }

  private put(spaceId: string, flowId: string) {
    if (this.of(spaceId).includes(flowId)) return false;
    this.bySpace = { ...this.bySpace, [spaceId]: [...this.of(spaceId), flowId] };
    return true;
  }

  private save() {
    writeJsonFile(this.file, this.bySpace);
  }

  /** See handover/state.ts. */
  handover(): SpaceState<z.infer<typeof Uses>> {
    return {
      schema: Uses,
      export: ({ spaces }) => Object.fromEntries(Object.entries(this.bySpace).filter(([id]) => spaces.has(id))),
      import: (part, { spaces, workflow }) =>
        this.fill(
          Object.entries(part).flatMap(([spaceId, flows]) =>
            spaces.has(spaceId) ? flows.flatMap((id) => workflow(id) ?? []).map((flowId) => ({ spaceId, flowId })) : [],
          ),
        ),
      drop: ({ spaces }) => {
        this.bySpace = Object.fromEntries(Object.entries(this.bySpace).filter(([id]) => !spaces.has(id)));
        this.save();
      },
    };
  }
}
