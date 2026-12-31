import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeJsonFile } from "../json-file";
import { HOLDS_TEXT_SCRIPT } from "../site/holds-text";
import { PAGE_SCRIPT } from "./page-storage";
import { readKept } from "./site-messages";

// What the pages of Sites served at a keyed address keep with localStorage and sessionStorage (page-storage.ts):
// localStorage in a file per space, `<space id>.json`, sessionStorage in memory only. For a machine's Sites the files are
// in `<client's folder>/site-storage`; for Meatspace's own over a link, in `<config>/data/link-site-storage/<link>`.

/** The path under a Site's address that's the client's own, not the Site's. */
export const OWN = ".meatspace";

/** The most an area holds, in characters of keys and values, as its page's script says too. */
const MOST_CHARS = 5_000_000;
/** The most a change may be as sent: MOST_CHARS as JSON, whatever the characters. */
export const MOST_BODY = 32 * 1024 * 1024;
/** What all tabs' sessionStorage may hold together, and how many tabs: the least used goes first. */
const MOST_SESSION_CHARS = 50_000_000;
const MOST_TABS = 500;
/** How many pages' last change is remembered for each area. */
const MOST_PAGES = 100;

const Items = z.array(z.tuple([z.string(), z.string()]));

/** What one page changed: what it cleared, then set or removed (null). `seq` counts that page's changes. */
export const Change = z.object({
  page: z.string().max(64),
  seq: z.number().int(),
  clear: z.boolean(),
  changes: z.array(z.tuple([z.string(), z.string().nullable()])),
});
export type Change = z.infer<typeof Change>;

/** The area of the space's Site: its localStorage, or with `tab` that tab's sessionStorage. */
export type AreaName = { space: string; tab?: string | undefined };

type Area = { rev: number; items: Map<string, string>; seen: Map<string, number> };

/** It would hold more than it may. */
export class FullError extends Error {}

const charsOf = (items: Map<string, string>) =>
  [...items].reduce((n, [key, value]) => n + key.length + value.length, 0);

export class SiteStorage {
  private readonly locals = new Map<string, Area>();
  /** The least recently used first. */
  private readonly tabs = new Map<string, Area>();

  /** `space` in what's asked here is a space the server says has a Site on this machine, so it's safe in a file's name. */
  constructor(private readonly dir: () => string) {}

  read(name: AreaName): { rev: number; items: [string, string][] } {
    const { rev, items } = this.area(name);
    return { rev, items: [...items] };
  }

  /** Kept once it returns. One overtaken by a later one from its page is passed over. */
  change(name: AreaName, { page, seq, clear, changes }: Change) {
    const area = this.area(name);
    if (seq <= (area.seen.get(page) ?? 0)) return;
    const items = new Map(clear ? [] : area.items);
    for (const [key, value] of changes) {
      if (value === null) items.delete(key);
      else items.set(key, value);
    }
    if (charsOf(items) > MOST_CHARS) throw new FullError("this Site's storage is full");
    if (name.tab === undefined) this.save(name.space, items);
    area.items = items;
    // Not one an area has had before, whatever the client was started again since.
    area.rev = Math.max(area.rev + 1, Date.now());
    area.seen.delete(page);
    area.seen.set(page, seq);
    if (area.seen.size > MOST_PAGES) area.seen.delete(area.seen.keys().next().value as string);
    if (name.tab === undefined) return;
    this.tabs.set(`${name.space}/${name.tab}`, area);
    this.trimTabs();
  }

  /** The script for a page of the space's Site. */
  script(space: string): string {
    return `(${PAGE_SCRIPT})(${JSON.stringify(this.read({ space }))});\n${HOLDS_TEXT_SCRIPT}\n`;
  }

  private file(space: string) {
    return join(this.dir(), `${space}.json`);
  }

  private save(space: string, items: Map<string, string>) {
    mkdirSync(this.dir(), { recursive: true, mode: 0o700 });
    writeJsonFile(this.file(space), [...items]);
  }

  /** By space as well as tab: another Site's page in the same tab knows the tab's name. */
  private area({ space, tab }: AreaName): Area {
    const areas = tab === undefined ? this.locals : this.tabs;
    const key = tab === undefined ? space : `${space}/${tab}`;
    let area = areas.get(key);
    const items = () => (tab === undefined ? readKept(this.file(space), Items, console.error) : undefined) ?? [];
    area ??= { rev: Date.now(), items: new Map(items()), seen: new Map() };
    // A tab that has only read has nothing to keep, and anyone with the address can make up tabs.
    if (tab === undefined || area.seen.size) {
      areas.delete(key);
      areas.set(key, area);
    }
    return area;
  }

  private trimTabs() {
    let chars = [...this.tabs.values()].reduce((n, { items }) => n + charsOf(items), 0);
    for (const [key, { items }] of this.tabs) {
      if (chars <= MOST_SESSION_CHARS && this.tabs.size <= MOST_TABS) return;
      chars -= charsOf(items);
      this.tabs.delete(key);
    }
  }
}

/** Where a page's script tag goes: after what may precede a document's first element. */
const PREAMBLE = /^(?:\xef\xbb\xbf)?(?:\s|<!--[\s\S]*?-->|<![^>]*>|<\?[^>]*>)*/i;

/** The browser asks for these to show as a page; an old or plain one may not say. */
const SHOWN = [undefined, "document", "iframe", "frame"];

/**
 * `response`, the answer for `path` in a Site, with the storage script first if it's a page to show. `dest` is the
 * request's sec-fetch-dest.
 */
export async function withStorage(response: Response, path: string, dest: string | undefined): Promise<Response> {
  const type = response.headers.get("content-type") ?? "";
  if (response.status !== 200 || !response.body || !/^text\/html\b/i.test(type)) return response;
  const headers = new Headers(response.headers);
  // The same address answers a fetch with the file as it is.
  headers.append("vary", "sec-fetch-dest");
  if (!SHOWN.includes(dest)) return new Response(response.body, { status: 200, headers });
  const page = Buffer.from(await response.arrayBuffer());
  // As latin1 each byte is a character, so the page's own encoding is left as it is.
  const at = PREAMBLE.exec(page.toString("latin1"))?.[0].length ?? 0;
  const up = "../".repeat((path.split("?")[0] as string).split("/").length - 1);
  const tag = Buffer.from(`<script src="${up}${OWN}/storage.js"></script>`);
  const body = Buffer.concat([page.subarray(0, at), tag, page.subarray(at)]);
  headers.set("content-length", String(body.length));
  for (const stale of ["etag", "last-modified"]) headers.delete(stale);
  return new Response(body, { status: 200, headers });
}
