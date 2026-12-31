import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { Change, FullError, MOST_BODY, OWN, type SiteStorage, withStorage } from "../client/site-storage";
import { ISOLATED } from "./address";
import { type ServedSite, serveSite, siteErrors, under } from "./serve";

// A Site behind an address that's a key (address.ts), its pages kept apart from whoever serves it: by the client for
// the Sites on its machine (../client/site-app.ts), and by Meatspace for its own over a link (../linked/sites.ts).

export const NO_ADDRESS = "This address doesn't work any more. Open the Site from Meatspace again.";
/** A tab's name for its sessionStorage, as the page's script makes it. */
const TAB = /^[0-9a-f]{32}$/;

/** The Site an address with a good key is for. */
export type Keyed = {
  space: string;
  /** The address up to the page, ending with its slash. */
  base: string;
  /** Keeps what its pages have in localStorage and sessionStorage. */
  storage: SiteStorage;
  site: () => ServedSite;
  /** Gives the space's agent a handler's message. */
  send: (text: string) => Promise<unknown>;
  /** The answer as it's sent, where what lets it be given can end. */
  held?: (answer: Response) => Response;
};

/** Serves at `at` (a route with the key's parts, then the page) what `asked` finds, which checks the key. */
export const keyedSite = (at: string, asked: (c: Context) => Keyed | undefined) => {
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
      .get(`${at}/${OWN}/storage.js`, (c) => {
        const site = asked(c);
        if (!site) return c.text(NO_ADDRESS, 403);
        return c.body(site.storage.script(site.space), 200, {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
        });
      })
      .get(`${at}/${OWN}/storage`, (c) => {
        const site = asked(c);
        const area = site && areaAsked(c, site.space);
        if (!area) return c.text(NO_ADDRESS, 403);
        c.header("cache-control", "no-store");
        const now = site.storage.read(area);
        return c.req.query("since") === String(now.rev) ? c.body(null, 204) : c.json(now);
      })
      .post(`${at}/${OWN}/storage`, bodyLimit({ maxSize: MOST_BODY }), async (c) => {
        const site = asked(c);
        const area = site && areaAsked(c, site.space);
        if (!area) return c.text(NO_ADDRESS, 403);
        // Sent as plain text, so the browser asks nothing first: a page that's closing has no time to.
        const change = Change.safeParse(await c.req.json().catch(() => undefined));
        // A body can be held back until the address has stopped working.
        if (!asked(c)) return c.text(NO_ADDRESS, 403);
        if (!change.success) return c.text("that's no change to storage", 400);
        try {
          site.storage.change(area, change.data);
        } catch (e) {
          if (e instanceof FullError) return c.text(e.message, 413);
          throw e;
        }
        return c.text("saved");
      })
      .all(`${at}/*`, async (c) => {
        const found = asked(c);
        if (!found) return c.text(NO_ADDRESS, 403);
        const { space, base, send, held } = found;
        if (c.req.path === base.slice(0, -1)) return c.redirect(base);
        const still = () => (asked(c) ? undefined : c.text(NO_ADDRESS, 403));
        const answer = await serveSite(c, found.site(), { id: space, base, own: true, isolated: true, send, still });
        const page =
          c.req.method === "GET" ? await withStorage(answer, under(c, base), c.req.header("sec-fetch-dest")) : answer;
        // A HEAD's body is dropped unread.
        return held && c.req.method !== "HEAD" ? held(page) : page;
      })
      .all("*", (c) => c.text("There's no Site at this address. Open it from Meatspace.", 404))
  );
};
