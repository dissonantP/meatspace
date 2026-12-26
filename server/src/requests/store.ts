import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RequestEnd, SpaceColor } from "@meatspace/shared";
import { z } from "zod";
import { writeJsonFile } from "../json-file";
import { oneLine } from "../spaces/task-list";

const at = z.iso.datetime();

/** Something the user asked for: a card on the tracker. */
const StoredRequest = z.object({
  id: z.string(),
  title: z.string(),
  /** The machine of the agent that wrote the title, if not the one Meatspace runs on. */
  host: z.string().optional(),
  /** The user reworded it. */
  byUser: z.boolean().optional(),
  /** The space they asked, with its name and color as they last were: a finished request outlives it. */
  home: z.string(),
  homeName: z.string(),
  homeColor: SpaceColor.optional(),
  createdAt: at,
  /** When a turn about it last ended. */
  workedAt: at.optional(),
  doneAt: at.optional(),
  end: RequestEnd.optional(),
});
export type StoredRequest = z.infer<typeof StoredRequest>;

/** A message of the user's, and the requests it's about. */
const Ask = z.object({
  at,
  /** The space it was written in. */
  space: z.string(),
  requests: z.array(z.string()),
  /** The agent hasn't said what it's about, so it counts as about what the space was on before. */
  assumed: z.boolean().optional(),
});

const SpaceWork = z.object({
  /** The asks its agent's last turn is about: what that hands on, or does later in the background, is about them too. */
  asks: z.array(z.string()).default([]),
  startedAt: at.optional(),
  endedAt: at.optional(),
  /** What its agent said it needs the user for, and for which request. It only counts while the space is marked. */
  needs: z.object({ request: z.string(), what: z.string(), at }).optional(),
});
export type SpaceWork = z.infer<typeof SpaceWork>;

const Data = z.object({
  requests: z.array(StoredRequest).default([]),
  asks: z.record(z.string(), Ask).default({}),
  spaces: z.record(z.string(), SpaceWork).default({}),
});

/** How long an ask is remembered, unless its agent said it's about a request that's still open. */
const KEEP_ASKS_MS = 30 * 24 * 3600_000;
/** How many finished requests are kept for each space; the board shows older ones only when asked. */
const KEEP_FINISHED = 200;

/** The user's requests across all spaces, and which messages and spaces they go with, in `<config>/requests.json`. */
export class RequestStore {
  private readonly file: string;
  readonly data: z.infer<typeof Data>;

  constructor(dataDir: string) {
    this.file = join(dataDir, "requests.json");
    this.data = Data.parse(existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {});
  }

  save() {
    writeJsonFile(this.file, this.data);
  }

  request(id: string): StoredRequest | undefined {
    return this.data.requests.find((r) => r.id === id);
  }

  isOpen(id: string): boolean {
    const request = this.request(id);
    return !!request && !request.doneAt;
  }

  space(id: string): SpaceWork {
    this.data.spaces[id] ??= SpaceWork.parse({});
    return this.data.spaces[id];
  }

  /** The requests these asks are about. */
  resolve(asks: string[] = []): string[] {
    const ids = new Set(asks.flatMap((a) => this.data.asks[a]?.requests ?? []));
    return [...ids].filter((id) => this.request(id));
  }

  addAsk(id: string, ask: z.infer<typeof Ask>) {
    const { asks } = this.data;
    asks[id] = ask;
    const old = new Date(Date.parse(ask.at) - KEEP_ASKS_MS).toISOString();
    for (const [other, a] of Object.entries(asks))
      if (a.at < old && (a.assumed || !a.requests.some((r) => this.isOpen(r)))) delete asks[other];
  }

  add(home: { id: string; name: string; color?: SpaceColor | undefined }, title: string, at: string, host?: string) {
    const request: StoredRequest = {
      id: randomUUID(),
      title: oneLine(title),
      ...(host && { host }),
      home: home.id,
      homeName: home.name,
      ...(home.color && { homeColor: home.color }),
      createdAt: at,
    };
    this.data.requests.push(request);
    return request;
  }

  close(request: StoredRequest, at: string, end?: RequestEnd) {
    request.doneAt = at;
    request.end = end;
    const finished = this.data.requests
      .filter((r) => r.home === request.home && r.doneAt)
      .sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? ""));
    const old = new Set(finished.slice(KEEP_FINISHED));
    if (old.size) this.data.requests = this.data.requests.filter((r) => !old.has(r));
  }

  reopen(request: StoredRequest) {
    request.doneAt = undefined;
    request.end = undefined;
  }

  remove(id: string) {
    this.data.requests = this.data.requests.filter((r) => r.id !== id);
  }
}

export const clip = (text: string, max: number) => {
  const all = text.trim();
  return all.length > max ? `${all.slice(0, max - 1).trimEnd()}…` : all;
};
