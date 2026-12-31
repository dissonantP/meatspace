import { CreateSiteRequest, SpaceId, type SpaceWithState, sitePath } from "@meatspace/shared";
import { type ErrorHandler, Hono } from "hono";
import { ConflictError } from "../agents/manager";
import { OWN, withStorage } from "../client/site-storage";
import { idParam, withBody } from "../http";
import type { LinkSites } from "../linked/sites";
import type { SpaceAgents } from "../spaces/agent";
import { errorResponses } from "../spaces/routes";
import { SpaceNotFoundError } from "../spaces/store";
import { serveSite, siteErrors, under } from "./serve";
import type { Sites } from "./sites";

/**
 * A space's site under /api/spaces/:id: Create site, in a new folder (answering with the space and
 * its state from `stateOf`, as the spaces API does), adopting a default folder that's already a site.
 */
export const siteApiRoutes = (sites: Sites, stateOf: SpaceAgents["stateOf"], linkSites?: Pick<LinkSites, "address">) =>
  new Hono()
    .onError(errorResponses)
    // For a linked Meatspace's user alone, whom only Meatspace itself can name: nobody else is given such a key.
    .get("/:id/site", (c) => {
      const link = c.get("linkUser");
      if (link === undefined || !linkSites) return c.json({ error: "not found" }, 404);
      return c.json(linkSites.address(link, idParam(c, SpaceId, "space")));
    })
    .post("/:id/site", withBody(CreateSiteRequest), async (c) => {
      const space = await sites.create(idParam(c, SpaceId, "space"), c.var.body.folder);
      return c.json({ ...space, ...stateOf(space.id) } satisfies SpaceWithState, 201);
    })
    .post("/:id/site/adopt", async (c) => {
      const space = await sites.adopt(idParam(c, SpaceId, "space"));
      return space ? c.json({ ...space, ...stateOf(space.id) } satisfies SpaceWithState) : c.body(null, 204);
    });

const errors: ErrorHandler = (e, c) => {
  if (e instanceof SpaceNotFoundError) return c.text(e.message, 404);
  if (e instanceof ConflictError) return c.text(e.message, 409);
  return siteErrors(e, c);
};

/**
 * Where the space's Site on the machine `host` is served now, for whoever is logged in; undefined if the user hasn't
 * given that machine an address for its Sites.
 */
export type AddressThere = (spaceId: string, host: string) => Promise<string | undefined>;

/**
 * Spaces' sites at their permalinks, /site/<space id>/…, which the caller puts behind the app's login. A site on this
 * machine is served there. One on another machine is served by that machine, and its permalink leads to its address.
 */
export const siteRoutes = (
  sites: Sites,
  addressThere: AddressThere,
  send: (spaceId: string, text: string) => unknown,
  /** The script that brings what a handed-over Site's pages had stored into this browser, if the space is one. */
  handedData?: (spaceId: string) => string | undefined,
) =>
  new Hono().onError(errors).all("/:id/*", async (c) => {
    const id = c.req.param("id");
    if (!SpaceId.safeParse(id).success) return c.text("there's no such space", 404);
    const base = sitePath(id);
    // The permalink without its slash: with it, so the site's own links work.
    if (c.req.path === base.slice(0, -1)) return c.redirect(base);
    const { host, ...site } = sites.find(id);
    if (site.runner) {
      // Only from the site's own pages (or typed in): another app on this site can't run them, even with a GET.
      const own = ["same-origin", "none", undefined].includes(c.req.header("sec-fetch-site"));
      const served = { ...site, runner: site.runner };
      const serve = () => serveSite(c, served, { id, base, own, send: async (text) => send(id, text) });
      const seed = handedData?.(id);
      if (seed === undefined) return serve();
      const path = under(c, base);
      if (path.split("?")[0] === `${OWN}/storage.js`)
        return c.body(seed, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" });
      return withStorage(await serve(), path, c.req.header("sec-fetch-dest"));
    }
    if (!["GET", "HEAD"].includes(c.req.method)) return c.text("this site has its own address", 405);
    // Opened, not fetched: the pages of this machine's own sites, on the App's origin, could read the address.
    if (!["navigate", undefined].includes(c.req.header("sec-fetch-mode")))
      return c.text("this site has its own address: open it", 403);
    c.header("cache-control", "no-store");
    c.header("referrer-policy", "no-referrer");
    const there = await addressThere(id, host);
    if (there) return c.redirect(there + under(c, base));
    return c.text(
      `${host} has no address for its Sites yet. Set "Address of its Sites" in Admin › Ephemeral environments › ${host}, then open this Site again.`,
      404,
    );
  });
