import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AddTaskEntry,
  ChangeTaskEntry,
  MAX_TASK_ENTRIES,
  type SetTaskList,
  SpaceId,
  type TaskEntry,
  TaskList,
} from "@meatspace/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { usersOnly } from "../auth/middleware";
import { idParam, withBody } from "../http";
import { writeJsonFile } from "../json-file";
import { errorResponses } from "./routes";
import type { SpaceStore } from "./store";

const Stored = TaskList.extend({
  /** The user changed it and the agent hasn't been told yet, so the agent can't replace it until it has. */
  userEdited: z.boolean().optional(),
});
type Stored = z.infer<typeof Stored>;

/** Text as it's kept: one line with nothing invisible in it, whoever wrote it. */
export const oneLine = (text: string) => text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();

/**
 * Each space's task list, in `<config>/task-lists.json`. The agent replaces the whole list; the user changes one entry
 * at a time. Neither loses the other's: a list the user changed is the agent's to replace only once it has been told.
 * An agent isn't given what one on another machine wrote (the space had moved): neither machine trusts the other.
 */
export class TaskLists {
  private readonly file: string;
  private readonly lists: Map<string, Stored>;

  constructor(
    dataDir: string,
    private readonly spaces: SpaceStore,
  ) {
    this.file = join(dataDir, "task-lists.json");
    this.lists = new Map(
      existsSync(this.file)
        ? Object.entries(z.record(z.string(), Stored).parse(JSON.parse(readFileSync(this.file, "utf8"))))
        : [],
    );
    spaces.onDelete((ids) => {
      const gone = [...ids].filter((id) => this.lists.delete(id));
      if (gone.length) this.save();
    });
  }

  get(spaceId: string): TaskList {
    const { entries, updatedAt } = this.stored(spaceId);
    return { entries, ...(updatedAt && { updatedAt }) };
  }

  /**
   * The list as the agent on `host` is about to be told it, how many entries are kept from it as another machine's,
   * and whether the user changed the list since the last time.
   */
  tell(spaceId: string, host?: string): { entries: TaskEntry[]; withheld: number; userEdited: boolean } {
    // Not `stored`: a turn of a space just deleted must not fail for this.
    const { userEdited = false, ...list } = this.lists.get(spaceId) ?? { entries: [] };
    if (userEdited) this.put(spaceId, list);
    const entries = list.entries.filter((e) => isShownTo(e, host));
    return { entries, withheld: list.entries.length - entries.length, userEdited };
  }

  isUserEdited(spaceId: string): boolean {
    return !!this.stored(spaceId).userEdited;
  }

  /** The new list of the agent on `host`. An entry with the words of one it was told (as `same` compares them) stays that entry. */
  replace(
    spaceId: string,
    entries: SetTaskList["entries"],
    { host, same = (a, b) => a === b }: { host?: string | undefined; same?: (a: string, b: string) => boolean } = {},
  ): TaskList {
    const old = this.stored(spaceId).entries.filter((e) => isShownTo(e, host));
    const next = entries.map(({ text, status }): TaskEntry => {
      const line = oneLine(text);
      const at = old.findIndex((e) => same(e.text, line));
      const [kept] = at < 0 ? [] : old.splice(at, 1);
      return kept ? { ...kept, status } : { id: randomUUID(), text: line, status, ...(host && { host }) };
    });
    this.put(spaceId, { entries: next, updatedAt: new Date().toISOString() });
    return this.get(spaceId);
  }

  add(spaceId: string, { text }: AddTaskEntry): TaskList {
    return this.edit(spaceId, (entries) => {
      if (entries.length >= MAX_TASK_ENTRIES)
        throw new HTTPException(409, { message: `the list is full (${MAX_TASK_ENTRIES} entries)` });
      return [...entries, { id: randomUUID(), text: oneLine(text), status: "next", fromUser: true }];
    });
  }

  change(spaceId: string, id: string, { text, status }: ChangeTaskEntry): TaskList {
    return this.edit(spaceId, (entries) => {
      mustHave(entries, id);
      return entries.map((e) => {
        if (e.id !== id) return e;
        const line = text ? oneLine(text) : e.text;
        // Saved as it was, the words are still whoever's they were.
        const words = line !== e.text && { text: line, fromUser: true };
        return { ...e, ...(status && { status }), ...words };
      });
    });
  }

  remove(spaceId: string, id: string): TaskList {
    return this.edit(spaceId, (entries) => {
      mustHave(entries, id);
      return entries.filter((e) => e.id !== id);
    });
  }

  private edit(spaceId: string, change: (entries: TaskEntry[]) => TaskEntry[]): TaskList {
    const entries = change(this.stored(spaceId).entries);
    this.put(spaceId, { entries, updatedAt: new Date().toISOString(), userEdited: true });
    return this.get(spaceId);
  }

  private stored(spaceId: string): Stored {
    this.spaces.get(spaceId);
    return this.lists.get(spaceId) ?? { entries: [] };
  }

  private put(spaceId: string, list: Stored) {
    this.lists.set(spaceId, list);
    this.save();
  }

  private save() {
    writeJsonFile(this.file, Object.fromEntries(this.lists));
  }
}

const isShownTo = (e: TaskEntry, host?: string) => e.fromUser || e.host === host;

function mustHave(entries: TaskEntry[], id: string) {
  if (!entries.some((e) => e.id === id))
    throw new HTTPException(404, { message: "that entry is no longer on the list" });
}

/**
 * A space's task list under /api/spaces/:id/task-list. Changes are the user's, one entry each, so a device with an old
 * list can't undo another's; an agent sets its own space's with the set_task_list tool. Each answers with the list.
 */
export const taskListRoutes = (lists: TaskLists) =>
  new Hono()
    .onError(errorResponses)
    .get("/:id/task-list", (c) => c.json(lists.get(idParam(c, SpaceId, "space"))))
    .post("/:id/task-list", usersOnly, withBody(AddTaskEntry), async (c) =>
      c.json(lists.add(idParam(c, SpaceId, "space"), c.var.body), 201),
    )
    .patch("/:id/task-list/:entry", usersOnly, withBody(ChangeTaskEntry), async (c) =>
      c.json(lists.change(idParam(c, SpaceId, "space"), c.req.param("entry"), c.var.body)),
    )
    .delete("/:id/task-list/:entry", usersOnly, (c) =>
      c.json(lists.remove(idParam(c, SpaceId, "space"), c.req.param("entry"))),
    );
