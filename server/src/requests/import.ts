import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { ActivityEvent } from "@meatspace/shared";
import { z } from "zod";
import { writeJsonFile } from "../json-file";
import type { SpaceStore } from "../spaces/store";
import { StoredRequest, type TrackerData, trackerFile } from "./store";

/** How the tracker's file was before it had one request for each space, message and schedule: ids of the user's messages ("asks"). */
const OldTracker = z.looseObject({
  requests: z.array(StoredRequest).default([]),
  asks: z.record(z.string(), z.looseObject({ requests: z.array(z.string()) })),
  spaces: z.record(z.string(), z.looseObject({ asks: z.array(z.string()).default([]) })).default({}),
});

/** The task list each space had of its own, in `task-lists.json`. */
const OldLists = z.record(
  z.string(),
  z.object({
    entries: z.array(
      z.object({
        id: z.string(),
        text: z.string(),
        /** The user wrote its words. */
        fromUser: z.boolean().optional(),
        /** The machine of the agent that wrote it, if not the one Meatspace runs on. */
        host: z.string().optional(),
      }),
    ),
    updatedAt: z.string().optional(),
    userEdited: z.boolean().optional(),
  }),
);

type Spaces = Pick<SpaceStore, "has" | "get">;

const read = (file: string): unknown => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined);

/**
 * Carries what's stored over from before task 462, once, before any of it is loaded. It can be cut off anywhere and run
 * again: the asks go last, and what's made of a list's entry has the entry's id.
 */
export function importOldTracker(dataDir: string, spaces: Spaces) {
  importAsks(dataDir);
  importLists(dataDir, spaces);
}

function importAsks(dataDir: string) {
  const old = OldTracker.safeParse(read(trackerFile(dataDir)));
  if (!old.success) return;
  const { requests, asks, spaces } = old.data;
  /** The one request that stands for what the asks were about: the last that's still open. */
  const requestOf = (ids: string[]) => {
    const about = ids.flatMap((a) => asks[a]?.requests ?? []).flatMap((id) => requests.find((r) => r.id === id) ?? []);
    return (about.findLast((r) => !r.doneAt) ?? about.at(-1))?.id;
  };
  const translated = <T extends { asks?: string[] | undefined }>({ asks: ids, ...rest }: T) => {
    const request = ids && requestOf(ids);
    return { ...rest, ...(request && { request }) };
  };
  for (const name of ["inbox.json", "tasks.json"]) {
    const file = join(dataDir, name);
    const kept = z.array(z.looseObject({ asks: z.array(z.string()).optional() })).safeParse(read(file));
    if (kept.success) writeJsonFile(file, kept.data.map(translated));
  }
  writeJsonFile(trackerFile(dataDir), {
    requests,
    spaces: Object.fromEntries(Object.entries(spaces).map(([id, work]) => [id, translated(work)])),
  });
}

/**
 * What was on a space's list becomes its requests: all that the user put there, and what its agent did only where the
 * space has no open one, or that would be the small steps of a request that's there.
 */
function importLists(dataDir: string, store: Spaces) {
  const file = join(dataDir, "task-lists.json");
  const lists = OldLists.optional().parse(read(file));
  if (!lists) return;
  const data = (read(trackerFile(dataDir)) ?? {}) as Partial<z.infer<typeof TrackerData>>;
  const requests = data.requests ?? [];
  const spaces = data.spaces ?? {};
  for (const [id, { entries, updatedAt, userEdited }] of Object.entries(lists)) {
    if (!store.has(id)) continue;
    const { name, settings } = store.get(id);
    const hasOpen = requests.some((r) => r.home === id && !r.doneAt);
    for (const { id: entryId, text, fromUser, host } of entries)
      if ((fromUser || !hasOpen) && !requests.some((r) => r.id === entryId))
        requests.push({
          id: entryId,
          title: text,
          ...(fromUser && { byUser: true }),
          ...(host && { host }),
          home: id,
          homeName: name,
          homeColor: settings.color,
          createdAt: updatedAt ?? new Date().toISOString(),
        });
    if (userEdited) spaces[id] = { ...spaces[id], userEdits: 1 };
  }
  writeJsonFile(trackerFile(dataDir), { requests, spaces });
  renameSync(file, join(dataDir, "task-lists.imported.json"));
}

/**
 * When an agent was last stopped, by its log; undefined if it had a turn since (see `Tracker.noteOldStops`). A turn that
 * only its hook told of ends alike whether it was stopped or not, so that stop isn't seen.
 */
export function stoppedAt(events: ActivityEvent[]): string | undefined {
  let at: string | undefined;
  const ownTurns = new Set<string>();
  for (const e of events) {
    if (e.type === "prompt" || e.type === "own_turn" || e.type === "turn_over") at = undefined;
    else if (e.type === "turn_end") at = e.stopReason === "cancelled" ? e.ts : undefined;
    else if (e.type === "background_task" && e.state === "running" && e.taskType === "turn") {
      ownTurns.add(e.taskId);
      at = undefined;
    } else if (e.type === "background_task" && e.state === "stopped" && (e.byUser || ownTurns.has(e.taskId))) at = e.ts;
  }
  return at;
}
