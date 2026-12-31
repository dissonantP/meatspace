import { rmSync } from "node:fs";
import { join } from "node:path";
import type { LinkSite } from "@meatspace/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { RateLimit } from "../agents/off-machine";
import { MOST_BODY, SiteStorage } from "../client/site-storage";
import { linkSitesKey, siteToken, validToken } from "../site/address";
import { keyedSite } from "../site/keyed";
import type { Sites } from "../site/sites";
import { DocNotFoundError } from "../spaces/docs";
import { HOST_KEY, LinkedError, type Links, operates } from "./links";
import type { LinkRecord } from "./store";

/** The path a proxy in front of Meatspace has to let through without its sign-in: the key in it is the protection. */
export const LINK_SITE_PATH = "/linked-site";

export type LinkSitesOptions = {
  links: Links;
  /** Whether the link has full access just now. */
  full: (link: string) => boolean;
  /** Whether the other end is there just now: one turned off or removed over there is only known by its silence. */
  connected: (link: LinkRecord) => boolean;
  sites: Pick<Sites, "find">;
  /** Rejects if a handler run for a link may not write that file of its space (see not-written.ts). */
  handlerMayWrite: (space: string, path: string) => Promise<void>;
  /** The secret that signs Meatspace's login. */
  secret: () => string;
  /** Gives the space's agent what a handler says, as what the user of the link says. */
  send: (link: string, space: string, text: string) => Promise<unknown>;
  dataDir: string;
};

const WATCH_MS = 1000;
const NOT_OPEN = "that space's Site isn't open to you";
const ELSEWHERE = "This Site is on another machine than its Meatspace, so it can't be opened over a link.";

/**
 * This Meatspace's Sites as a linked one's user opens them: served here, at an address with a key for that link alone,
 * its pages apart from the App as a machine's Sites are (../site/keyed.ts). Every request is checked against what the
 * link gives just now.
 */
export class LinkSites {
  private readonly storage = new Map<string, SiteStorage>();
  /** The answers being sent, each ended once its link no longer lets it be. */
  private readonly answers = new Map<AbortController, { link: string; space: string }>();
  /** Looks, while answers are being sent, whether their links still are there: nothing says when one goes. */
  private watching: NodeJS.Timeout | undefined;
  /** The messages handlers send, for each link. */
  private readonly limit = new RateLimit(60);

  constructor(private readonly opts: LinkSitesOptions) {
    const { links } = opts;
    links.on("change", () => this.end());
    links.on("removed", ({ id }) => this.forget(id));
    // Another Meatspace starts with nothing: not with what the one before left in a page's storage either.
    links.on("approved", (link) => link.changed !== HOST_KEY && this.forget(link.id));
    links.on("replaced", ({ id }) => this.forget(id));
  }

  /** The link, if it lets its user reach the space's Site just now, and is connected. */
  private allowing(id: string, space: string): LinkRecord | undefined {
    const link = operates(this.opts.links, this.opts.full, id, space);
    return link && this.opts.connected(link) ? link : undefined;
  }

  private key({ id, peer = "", sitesEpoch }: LinkRecord) {
    return linkSitesKey(this.opts.secret(), [id, peer, String(sitesEpoch)]);
  }

  /** Where the space's Site is served for the link, for a week. */
  address(linkId: string, space: string): LinkSite {
    const link = this.allowing(linkId, space);
    if (!link) throw new DocNotFoundError(NOT_OPEN);
    if (!this.opts.sites.find(space).runner) throw new DocNotFoundError(ELSEWHERE);
    return { path: `${LINK_SITE_PATH}/${linkId}/${space}/${siteToken(this.key(link), space)}/` };
  }

  /** What's served under LINK_SITE_PATH, with no login: the key is checked on every request. */
  app() {
    const site = keyedSite("/:link/:id/:token", (c) => {
      const { link: linkId = "", id = "", token = "" } = c.req.param() as Record<string, string>;
      const link = this.allowing(linkId, id);
      if (!link || !validToken(this.key(link), id, token)) return undefined;
      return {
        space: id,
        base: `${LINK_SITE_PATH}/${linkId}/${id}/${token}/`,
        storage: this.storageOf(linkId),
        site: () => {
          const { runner, ...site } = this.opts.sites.find(id);
          if (!runner) throw new DocNotFoundError(ELSEWHERE);
          // What a handler writes for the link is checked as it's written, as what the link itself writes is.
          const write = async (path: string) => {
            await this.opts.handlerMayWrite(id, path);
            if (!this.allowing(linkId, id)) throw new LinkedError(NOT_OPEN, 403);
          };
          const handler: typeof runner.handler = (name, request, send) => runner.handler(name, request, send, write);
          return { ...site, runner: { ...runner, handler } };
        },
        send: async (text) => {
          // A handler may run on after the link stops letting it.
          if (!this.allowing(linkId, id)) throw new LinkedError(NOT_OPEN, 403);
          if (!this.limit.allow(linkId)) throw new LinkedError("too much at once: try a little later", 429);
          await this.opts.send(linkId, id, text);
        },
        held: (answer) => this.held(answer, { link: linkId, space: id }),
      };
    });
    // Only here: what the client on a machine takes, and Meatspace's own Sites, are as they were.
    return new Hono().use(bodyLimit({ maxSize: MOST_BODY })).route("/", site);
  }

  private storageOf(link: string): SiteStorage {
    const kept = this.storage.get(link) ?? new SiteStorage(() => this.folder(link));
    this.storage.set(link, kept);
    return kept;
  }

  private folder(link: string) {
    return join(this.opts.dataDir, "link-site-storage", link);
  }

  private forget(link: string) {
    this.storage.delete(link);
    rmSync(this.folder(link), { recursive: true, force: true });
  }

  /** A command's output goes on for as long as it runs: it ends with what lets the link have it. */
  private held(answer: Response, of: { link: string; space: string }): Response {
    if (!answer.body) return answer;
    // The link may have stopped letting it while the answer was being made.
    if (!this.allowing(of.link, of.space)) {
      void answer.body.cancel();
      return new Response(NOT_OPEN, { status: 403 });
    }
    const stop = new AbortController();
    this.answers.set(stop, of);
    this.watching ??= setInterval(() => this.stopRefused(), WATCH_MS).unref();
    const through = new TransformStream<Uint8Array, Uint8Array>();
    answer.body
      .pipeTo(through.writable, { signal: stop.signal })
      .catch(() => undefined)
      .finally(() => {
        this.answers.delete(stop);
        if (this.answers.size) return;
        clearInterval(this.watching);
        this.watching = undefined;
      });
    return new Response(through.readable, answer);
  }

  /**
   * After anything that may have taken access away: a link without full access, however it lost it, has its addresses
   * ended for good, and answers its link doesn't let be sent any more stop.
   */
  end() {
    const { links, full } = this.opts;
    for (const link of links.all()) if (!links.live(link) || !full(link.id)) links.endSites(link.id);
    this.stopRefused();
  }

  private stopRefused() {
    for (const [stop, { link, space }] of this.answers) if (!this.allowing(link, space)) stop.abort();
  }
}
