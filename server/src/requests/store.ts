import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RequestEnd, RequestStatus, type SpaceColor, SpaceColor as SpaceColorSchema } from "@meatspace/shared";
import { z } from "zod";
import { linkOrigin } from "../agents/off-machine";
import { addNew, type SpaceState } from "../handover/state";
import { writeJsonFile } from "../json-file";

const at = z.iso.datetime();

/** Something the user asked for, or a part of it that a space was handed: a task on the tracker. */
export const StoredRequest = z.object({
  id: z.string(),
  title: z.string(),
  /** The request it's a part of. That one may be in another space, finished, or gone. */
  parent: z.string().optional(),
  /** The machine of the agent that wrote the title, if not the one Meatspace runs on. */
  host: z.string().optional(),
  /** The user wrote or reworded it. */
  byUser: z.boolean().optional(),
  /**
   * A part handed to a linked Meatspace, where it's a task of its own: how that one stood when last heard. Nothing
   * here starts an agent on it.
   */
  handed: z.object({ link: z.string(), status: RequestStatus.optional() }).optional(),
  /** The link whose user did, operating this Meatspace (see `Tracker.lapsed`). */
  link: z.string().optional(),
  /** Its space's agent may be started on it though that space never had one: the user added it, or it was to wait its turn. */
  wanted: z.boolean().optional(),
  /** The space it belongs to, with its name and color as they last were: a finished request outlives it. */
  home: z.string(),
  homeName: z.string(),
  homeColor: SpaceColorSchema.optional(),
  createdAt: at,
  /** When a turn about it last ended. */
  workedAt: at.optional(),
  doneAt: at.optional(),
  end: RequestEnd.optional(),
  /** When it was reopened, or what it waited for was done. */
  openedAt: at.optional(),
  /** Meatspace started its agent on it, since nothing went on with it. It does so once, until it's opened again. */
  startedAt: at.optional(),
  /** What was said last at the end of a turn about it. */
  said: z.string().optional(),
  /** A turn about it was stopped, by the user or an agent above it, and there was none since. */
  stopped: at.optional(),
  /** The open request that has to be done before it goes on. */
  waits: z.string().optional(),
  /** What `space`'s agent said it needs the user for. It can't go on without that. */
  blocked: z.object({ what: z.string(), at, space: z.string() }).optional(),
});
export type StoredRequest = z.infer<typeof StoredRequest>;

export const SpaceWork = z.object({
  /** The request its agent is on: what it sends, or does later in the background, is about it. Kept when that's finished. */
  request: z.string().optional(),
  /** While a turn is about none: the one before, which what the user writes next goes on with. */
  before: z.string().optional(),
  /** What started its last turn, in a line, for work that belongs to no request. */
  title: z.string().optional(),
  startedAt: at.optional(),
  endedAt: at.optional(),
  /** The user started its last turn. */
  byUser: z.boolean().optional(),
  /** Its agent was stopped, by the user or an agent above it, and it had no turn since. */
  stopped: at.optional(),
  /** As kept before a block was its request's (`blocked`); moved there when read. */
  needs: z.object({ request: z.string(), what: z.string(), at }).optional(),
  /** What the user put aside, of what the space waits for them for (see `askKey`). */
  aside: z.array(z.string()).optional(),
  /** How many changes of the user's to its requests its agent hasn't been told of yet. */
  userEdits: z.number().optional(),
});
export type SpaceWork = z.infer<typeof SpaceWork>;

export const TrackerData = z.object({
  requests: z.array(StoredRequest).default([]),
  spaces: z.record(z.string(), SpaceWork).default({}),
  /** What was stopped before stops were kept here has been noted (see `Tracker.noteOldStops`). */
  stopsNoted: z.boolean().optional(),
});

/** How many finished requests are kept for each space; the board shows older ones only when asked. */
const KEEP_FINISHED = 200;

export const trackerFile = (dataDir: string) => join(dataDir, "requests.json");

/** The user's requests across all spaces, as a forest, and how each space stands to them, in `<config>/requests.json`. */
export class RequestStore {
  private readonly file: string;
  readonly data: z.infer<typeof TrackerData>;

  constructor(dataDir: string) {
    this.file = trackerFile(dataDir);
    this.data = TrackerData.parse(existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {});
  }

  save() {
    writeJsonFile(this.file, this.data);
  }

  request(id?: string): StoredRequest | undefined {
    return id === undefined ? undefined : this.data.requests.find((r) => r.id === id);
  }

  space(id: string): SpaceWork {
    this.data.spaces[id] ??= {};
    return this.data.spaces[id];
  }

  /** The request and those it's a part of, from itself up. */
  upFrom(id?: string): StoredRequest[] {
    const up: StoredRequest[] = [];
    for (let r = this.request(id); r && !up.includes(r); r = this.request(r.parent)) up.push(r);
    return up;
  }

  isWithin(id: string, top: string): boolean {
    return this.upFrom(id).some((r) => r.id === top);
  }

  add(
    home: { id: string; name: string; color?: SpaceColor | undefined },
    title: string,
    more: Pick<StoredRequest, "parent" | "host" | "byUser" | "link" | "wanted" | "handed">,
  ) {
    const request: StoredRequest = {
      id: randomUUID(),
      title: oneLine(title),
      ...more,
      home: home.id,
      homeName: home.name,
      homeColor: home.color,
      createdAt: new Date().toISOString(),
    };
    this.data.requests.push(request);
    return request;
  }

  close(request: StoredRequest, at: string, end?: RequestEnd) {
    request.doneAt = at;
    request.end = end;
    request.waits = undefined;
    request.blocked = undefined;
    this.release(request.id);
    const finished = this.data.requests
      .filter((r) => r.home === request.home && r.doneAt)
      .sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? ""));
    for (const old of finished.slice(KEEP_FINISHED)) this.remove(old.id);
  }

  reopen(request: StoredRequest) {
    request.doneAt = undefined;
    request.end = undefined;
    this.goesOn(request);
  }

  /** It can be started again. */
  private goesOn(request: StoredRequest) {
    request.openedAt = new Date().toISOString();
    request.startedAt = undefined;
    request.stopped = undefined;
    request.waits = undefined;
    request.blocked = undefined;
  }

  /** What waits for a request that's over goes on. */
  private release(id: string) {
    for (const r of this.data.requests) if (r.waits === id) this.goesOn(r);
  }

  /** Whether request `id` can't be done before `other` is: it waits for it, or for something that does, or a part of it does. */
  needs(id: string, other: string, seen = new Set<string>()): boolean {
    if (id === other) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    const next = this.data.requests.filter((r) => !r.doneAt && r.parent === id).map((r) => r.id);
    const waits = this.request(id)?.waits;
    return [...next, ...(waits ? [waits] : [])].some((n) => this.needs(n, other, seen));
  }

  /** Takes it off, with its finished subtasks; its open ones become its parent's. */
  remove(id: string) {
    const gone = this.request(id);
    if (!gone) return;
    this.data.requests = this.data.requests.filter((r) => r !== gone);
    this.release(id);
    for (const work of Object.values(this.data.spaces)) {
      if (work.request === id) work.request = gone.parent;
      if (work.before === id) work.before = gone.parent;
    }
    for (const part of this.data.requests.filter((r) => r.parent === id)) {
      part.parent = gone.parent;
      if (part.doneAt) this.remove(part.id);
    }
  }

  /** See handover/state.ts: the requests of the handed spaces, and how those stand to them. */
  handover(): SpaceState<Pick<z.infer<typeof TrackerData>, "requests" | "spaces">> {
    return {
      schema: z.object({ requests: z.array(StoredRequest), spaces: z.record(z.string(), SpaceWork) }),
      export: ({ spaces }) => ({
        requests: this.data.requests.filter((r) => spaces.has(r.home)),
        spaces: Object.fromEntries(Object.entries(this.data.spaces).filter(([id]) => spaces.has(id))),
      }),
      import: (part, { spaces, origin, from }) => {
        const mine = part.requests.filter((r) => spaces.has(r.home));
        const known = new Set([...mine, ...this.data.requests].map((r) => r.id));
        const at = new Date().toISOString();
        const arriving = mine.map(
          ({
            host,
            link,
            byUser,
            wanted: _,
            startedAt: __,
            handed: ___,
            title,
            said,
            parent,
            waits,
            blocked,
            ...r
          }) => {
            // Neither the user's words there nor what their links did there become this user's.
            const there = byUser || link ? linkOrigin(from, "user") : origin(host, r.home);
            const lost = waits && !known.has(waits);
            return {
              ...r,
              title: oneLine(title),
              // Meatspace starts its agent on an open one by itself, unless it's stopped: it's the user's to start.
              ...(!r.doneAt && { stopped: at }),
              ...(said && { said: clip(said, 2000) }),
              host: there,
              parent: parent && known.has(parent) ? parent : undefined,
              waits: lost ? undefined : waits,
              blocked: lost
                ? { what: "It waited for a task that stayed behind", at, space: r.home }
                : blocked && spaces.has(blocked.space)
                  ? { ...blocked, what: clip(oneLine(blocked.what), 2000) }
                  : undefined,
            };
          },
        );
        this.data.requests = addNew(this.data.requests, arriving, (r) => r.id);
        const own = (id?: string) => (id && this.request(id) ? id : undefined);
        for (const [id, { byUser: _, ...work }] of Object.entries(part.spaces))
          if (spaces.has(id))
            this.data.spaces[id] ??= { ...work, request: own(work.request), before: own(work.before) };
        this.save();
      },
      // Not `remove`, which takes what waits for them as free to go on: that's blocked, for the user to say.
      drop: ({ spaces }) => {
        const gone = new Set(this.data.requests.filter((r) => spaces.has(r.home)).map((r) => r.id));
        const at = new Date().toISOString();
        this.data.requests = this.data.requests.filter((r) => !gone.has(r.id));
        for (const r of this.data.requests) {
          if (r.parent && gone.has(r.parent)) r.parent = undefined;
          if (r.blocked && spaces.has(r.blocked.space)) r.blocked.space = r.home;
          if (r.waits && gone.has(r.waits)) {
            r.waits = undefined;
            r.blocked = { what: "It waited for a task that was handed to another Meatspace", at, space: r.home };
          }
        }
        for (const id of spaces) delete this.data.spaces[id];
        for (const work of Object.values(this.data.spaces)) {
          if (work.request && gone.has(work.request)) work.request = undefined;
          if (work.before && gone.has(work.before)) work.before = undefined;
        }
        this.save();
      },
    };
  }
}

/** Text as it's kept: one line with nothing invisible in it, whoever wrote it. */
export const oneLine = (text: string) => text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();

export const clip = (text: string, max: number) => {
  const all = text.trim();
  return all.length > max ? `${all.slice(0, max - 1).trimEnd()}…` : all;
};
