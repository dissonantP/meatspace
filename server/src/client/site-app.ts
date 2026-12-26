import { Hono } from "hono";
import { cors } from "hono/cors";
import type { SitesThere } from "../machines/sites-api";
import { ISOLATED, validToken } from "../site/address";
import { siteRunner } from "../site/runner";
import { type ServedSite, serveSite, siteErrors } from "../site/serve";
import { workHere } from "./work";

/** What this machine's web server serves: `there`, once the server has said it, and only in the allowed `folders`. */
export type Served = { there?: SitesThere | undefined; folders: readonly string[]; attachments: string };

/**
 * A site here, with what runs for it. A handler works on the space's files as the server could: the server may have
 * written the handler itself. A command is only what the machine's own commands.json lists.
 */
export function siteHere({ folders, attachments }: Served, root: string, site: string): ServedSite {
  const { files, allowed } = workHere(folders, attachments);
  return { files: files(root), site, runner: siteRunner(files(root), allowed(root), site) };
}

/**
 * This machine's Sites as they're served, at /<space id>/<token>/…: only to who has the token (../site/address.ts),
 * whatever a web server in front of this checks. `send` keeps a handler's message for its space's agent.
 */
export const siteApp = (served: () => Served, send: (space: string, text: string) => Promise<unknown>) =>
  new Hono()
    .onError(siteErrors)
    .use(async (c, next) => {
      await next();
      for (const [name, value] of Object.entries(ISOLATED)) c.res.headers.set(name, value);
    })
    // To the browser the page's own requests come from elsewhere.
    .use(cors({ origin: "*" }))
    .all("/:id/:token/*", async (c) => {
      const { id, token } = c.req.param();
      const now = served();
      const known = now.there?.sites.find(({ space }) => space === id);
      if (!now.there || !known || !validToken(now.there.key, id, token))
        return c.text("This address doesn't work any more. Open the Site from Meatspace again.", 403);
      const base = `/${id}/${token}/`;
      if (c.req.path === base.slice(0, -1)) return c.redirect(base);
      const site = siteHere(now, known.root, known.site);
      return serveSite(c, site, { id, base, own: true, isolated: true, send: (text) => send(id, text) });
    })
    .all("*", (c) => c.text("There's no Site at this address. Open it from Meatspace.", 404));
