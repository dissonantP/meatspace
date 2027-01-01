import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { AgentManager } from "../agents/manager";
import type { SpaceState } from "../handover/state";
import { writeJsonFile } from "../json-file";
import { SpaceNotFoundError, type SpaceStore } from "./store";

/** The turn that gave a space new updates: whether the user began it, and what it replied, if anything. */
export type UpdateTurn = { fromUser: boolean; reply?: string | undefined };

/**
 * Which spaces have new updates, in `<config>/space-updates.json`: a space gets them when a turn
 * of its agent that is news ends (the user's, or another agent's message, report, brief or task
 * result; not a briefing alone), and loses them when the user opens it (`seen`). The listeners
 * hear who began the turn (`fromUser`), so agents talking to each other don't buzz the phone.
 */
export class SpaceUpdates {
  private readonly file: string;
  private readonly updated: Set<string>;
  private readonly listeners = new Set<(spaceId: string, turn: UpdateTurn) => void>();

  constructor(
    dataDir: string,
    private readonly spaces: SpaceStore,
    agents: AgentManager,
  ) {
    this.file = join(dataDir, "space-updates.json");
    this.updated = new Set(
      existsSync(this.file) ? z.array(z.string()).parse(JSON.parse(readFileSync(this.file, "utf8"))) : [],
    );
    agents.on((e) => {
      // A quiet reply isn't news.
      if (e.type !== "turn_end" || !e.update) return;
      const spaceId = agents.get(e.id)?.spaceId;
      if (!spaceId) return;
      if (e.quiet) return;
      this.change(() => this.updated.add(spaceId));
      for (const listener of this.listeners) listener(spaceId, { fromUser: e.fromUser, reply: e.reply });
    });
  }

  /** Calls `listener` with each space that gets new updates (again, if it already had some). */
  onUpdated(listener: (spaceId: string, turn: UpdateTurn) => void) {
    this.listeners.add(listener);
  }

  has(spaceId: string): boolean {
    return this.updated.has(spaceId);
  }

  /** The user has opened the space: its updates are reviewed. */
  seen(spaceId: string) {
    if (!this.spaces.has(spaceId)) throw new SpaceNotFoundError(`no space ${spaceId}`);
    if (this.updated.has(spaceId)) this.change(() => this.updated.delete(spaceId));
  }

  /** Makes the change and saves, dropping spaces deleted since. */
  private change(make: () => void) {
    make();
    for (const id of this.updated) if (!this.spaces.has(id)) this.updated.delete(id);
    writeJsonFile(this.file, [...this.updated]);
  }

  /** See handover/state.ts. */
  handover(): SpaceState<string[]> {
    return {
      schema: z.array(z.string()),
      export: ({ spaces }) => [...this.updated].filter((id) => spaces.has(id)),
      import: (part, { spaces }) =>
        this.change(() => {
          for (const id of part) if (spaces.has(id)) this.updated.add(id);
        }),
      drop: ({ spaces }) =>
        this.change(() => {
          for (const id of spaces) this.updated.delete(id);
        }),
    };
  }
}
