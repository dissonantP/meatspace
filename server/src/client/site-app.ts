import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import type { SitesThere } from "../machines/sites-api";
import { ISOLATED, validToken } from "../site/address";
import { siteRunner } from "../site/runner";
import { type ServedSite, serveSite, siteErrors, under } from "../site/serve";
import { Change, FullError, MOST_BODY, OWN, SiteStorage, withStorage } from "./site-storage";
import { workHere } from "./work";

/** What this machine's web server serves: `there`, once the server has said it, and only in the allowed `folders`. */
export type Served = {
  /** The config folder of a Meatspace installed on this machine, which no Site is served from (see work.ts). */
  installed?: string;
  there?: SitesThere | undefined;
  folders: readonly string[];
  attachments: string;
  /** Where what the Sites' pages keep in the browser is saved. */
  storage: string;
};

/**
 * A site here, with what runs for it. A handler works on the space's files as the server could: the server may have
 * written the handler itself. A command is only what the machine's own commands.json lists.
 */
export function siteHere({ folders, attachments, installed }: Served, root: string, site: string): ServedSite {
  const { files, allowed } = workHere(folders, attachments, undefined, () => installed);
  return { files: files(root), site, runner: siteRunner(files(root), allowed(root), site) };
}

const NO_ADDRESS = "This address doesn't work any more. Open the Site from Meatspace again.";
/** A tab's name for its sessionStorage, as the page's script makes it. */
const TAB = /^[0-9a-f]{32}$/;

/**
 * This machine's Sites as they're served, at /<space id>/<token>/…: only to who has the token (../site/address.ts),
 * whatever a web server in front of this checks. `send` keeps a handler's message for its space's agent.
 */
export const siteApp = (served: () => Served, send: (space: string, text: string) => Promise<unknown>) => {
  const storage = new SiteStorage(() => served().storage);
  /** The Site the address is for, if its token is good. */
  const asked = (c: Context) => {
    const { id = "", token = "" } = c.req.param() as Record<string, string>;
    const now = served();
    const known = now.there?.sites.find(({ space }) => space === id);
    if (!now.there || !known || !validToken(now.there.key, id, token)) return undefined;
    return { now, known, id, base: `/${id}/${token}/` };
  };
  const areaAsked = (c: Context, space: string) => {
    const tab = c.req.query("tab");
    return tab === undefined || TAB.test(tab) ? { space, tab } : undefined;
  };
  return (
    new Hono()
      .onError(siteErrors)
      .use(async (c, next) => {
        await next();
        for (const [name, value] of Object.entries(ISOLATED)) c.res.headers.set(name, value);
      })
      // To the browser the page's own requests come from elsewhere.
      .use(cors({ origin: "*" }))
      .get(`/:id/:token/${OWN}/storage.js`, (c) => {
        const site = asked(c);
        if (!site) return c.text(NO_ADDRESS, 403);
        return c.body(storage.script(site.id), 200, {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
        });
      })
      .get(`/:id/:token/${OWN}/storage`, (c) => {
        const site = asked(c);
        const area = site && areaAsked(c, site.id);
        if (!area) return c.text(NO_ADDRESS, 403);
        c.header("cache-control", "no-store");
        const now = storage.read(area);
        return c.req.query("since") === String(now.rev) ? c.body(null, 204) : c.json(now);
      })
      .post(`/:id/:token/${OWN}/storage`, bodyLimit({ maxSize: MOST_BODY }), async (c) => {
        const site = asked(c);
        const area = site && areaAsked(c, site.id);
        if (!area) return c.text(NO_ADDRESS, 403);
        // Sent as plain text, so the browser asks nothing first: a page that's closing has no time to.
        const change = Change.safeParse(await c.req.json().catch(() => undefined));
        if (!change.success) return c.text("that's no change to storage", 400);
        try {
          storage.change(area, change.data);
        } catch (e) {
          if (e instanceof FullError) return c.text(e.message, 413);
          throw e;
        }
        return c.text("saved");
      })
      .all("/:id/:token/*", async (c) => {
        const found = asked(c);
        if (!found) return c.text(NO_ADDRESS, 403);
        const { now, known, id, base } = found;
        if (c.req.path === base.slice(0, -1)) return c.redirect(base);
        const site = siteHere(now, known.root, known.site);
        const answer = await serveSite(c, site, {
          id,
          base,
          own: true,
          isolated: true,
          send: (text) => send(id, text),
        });
        return c.req.method === "GET" ? withStorage(answer, under(c, base), c.req.header("sec-fetch-dest")) : answer;
      })
      .all("*", (c) => c.text("There's no Site at this address. Open it from Meatspace.", 404))
  );
};
