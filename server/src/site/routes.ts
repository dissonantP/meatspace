import { CreateSiteRequest, LOCAL_HOST, SpaceId, type SpaceWithState, sitePath, siteViewPath } from "@meatspace/shared";
import { type Context, type ErrorHandler, Hono } from "hono";
import { cors } from "hono/cors";
import { getMimeType } from "hono/utils/mime";
import { HostError } from "../agents/host-exec";
import { ConflictError } from "../agents/manager";
import { FolderError } from "../agents/registry";
import { idParam, withBody } from "../http";
import type { SpaceAgents } from "../spaces/agent";
import { DocNotFoundError } from "../spaces/docs";
import { errorResponses } from "../spaces/routes";
import type { SpaceFiles } from "../spaces/space-files";
import { SpaceNotFoundError } from "../spaces/store";
import { ISOLATED, type SiteAddresses } from "./address";
import { CommandBusyError } from "./commands";
import type { Sites } from "./sites";

/** Where handlers are in a site folder: a request to `handlers/<name>` runs `handlers/<name>.js`. */
const HANDLERS = "handlers";
/** A request to `commands/<name>` runs what the site's commands.json lists under that name (see commands.ts). */
const COMMANDS = "commands";

/**
 * A space's site under /api/spaces/:id: Create site, in a new folder (answering with the space and
 * its state from `stateOf`, as the spaces API does), adopting a default folder that's already a site.
 */
export const siteApiRoutes = (sites: Sites, stateOf: SpaceAgents["stateOf"]) =>
  new Hono()
    .onError(errorResponses)
    .post("/:id/site", withBody(CreateSiteRequest), async (c) => {
      const space = await sites.create(idParam(c, SpaceId, "space"), c.var.body.folder);
      return c.json({ ...space, ...stateOf(space.id) } satisfies SpaceWithState, 201);
    })
    .post("/:id/site/adopt", async (c) => {
      const space = await sites.adopt(idParam(c, SpaceId, "space"));
      return space ? c.json({ ...space, ...stateOf(space.id) } satisfies SpaceWithState) : c.body(null, 204);
    });

/** `host`: the machine the site is on. */
type Send = (spaceId: string, text: string, host: string) => Promise<unknown>;

const errors: ErrorHandler = (e, c) => {
  if (e instanceof URIError) return c.text("bad path", 400);
  if (e instanceof SpaceNotFoundError || e instanceof DocNotFoundError || e instanceof FolderError)
    return c.text(e.message, 404);
  if (e instanceof CommandBusyError || e instanceof ConflictError) return c.text(e.message, 409);
  if (e instanceof HostError) return c.text(e.message, 503);
  console.error("site:", e);
  return c.text(e instanceof Error ? e.message : String(e), 500);
};

/**
 * Spaces' sites at their permalinks, /site/<space id>/…, which the caller puts behind the app's login. A site on this
 * machine is served there. One on another machine isn't: its permalink leads to its address (see `siteViewRoutes`).
 */
export const siteRoutes = (sites: Sites, addresses: SiteAddresses, send: Send) =>
  new Hono().onError(errors).all("/:id/*", async (c) => {
    const id = c.req.param("id");
    if (!SpaceId.safeParse(id).success) return c.text("there's no such space", 404);
    // The permalink without its slash: with it, so the site's own links work.
    if (c.req.path === sitePath(id).slice(0, -1)) return c.redirect(sitePath(id));
    const site = sites.find(id);
    if (site.host !== LOCAL_HOST) {
      if (!["GET", "HEAD"].includes(c.req.method)) return c.text("this site has its own address", 405);
      // Opened, not fetched: the pages of this machine's own sites, on the App's origin, could read the address.
      if (!["navigate", undefined].includes(c.req.header("sec-fetch-mode")))
        return c.text("this site has its own address: open it", 403);
      c.header("cache-control", "no-store");
      c.header("referrer-policy", "no-referrer");
      return c.redirect(addresses.make(id, site.host) + under(c, sitePath(id)));
    }
    // Only from the site's own pages (or typed in): another app on this site can't run them, even with a GET.
    const own = ["same-origin", "none", undefined].includes(c.req.header("sec-fetch-site"));
    return serve(c, site, { id, base: sitePath(id), own, send });
  });

/**
 * Sites on other machines, each at an address only a login gives out (see address.ts): /site-view/<space id>/<token>/….
 * Not behind the login, whose cookie the browser keeps from these pages.
 */
export const siteViewRoutes = (sites: Sites, addresses: SiteAddresses, send: Send) =>
  new Hono()
    .onError(errors)
    .use(async (c, next) => {
      await next();
      for (const [name, value] of Object.entries(ISOLATED)) c.res.headers.set(name, value);
    })
    // To the browser the page's own requests come from elsewhere.
    .use(cors({ origin: "*" }))
    .all("/:id/:token/*", async (c) => {
      const { id, token } = c.req.param();
      const base = siteViewPath(id, token);
      if (!SpaceId.safeParse(id).success) return c.text("there's no such space", 404);
      const known = siteIn(sites, id);
      if (!known || known.host === LOCAL_HOST || !addresses.valid(id, known.host, token)) {
        // An old address, in a bookmark say: through the login, for a new one.
        if (c.req.method === "GET" && c.req.header("sec-fetch-mode") === "navigate")
          return c.redirect(sitePath(id) + under(c, base));
        return c.text("this address doesn't work any more: open the site again", 403);
      }
      return serve(c, known, { id, base, own: true, send });
    });

/** What's asked for under `base`, with its query, as it was asked: Hono's own path is partly decoded. */
function under(c: Context, base: string): string {
  const { pathname, search } = new URL(c.req.url);
  return pathname.slice(base.length) + search;
}

/** The space's site; undefined without one, which nobody is told before their address is checked. */
function siteIn(sites: Sites, id: string) {
  try {
    return sites.find(id);
  } catch {
    return undefined;
  }
}

type Served = {
  id: string;
  /** The site's address. */
  base: string;
  /** Whether its own page asks. */
  own: boolean;
  send: Send;
};

/**
 * Answers a request to the site served at `base`: each page from the site folder, a folder's index.html for the
 * folder, and requests under `handlers/` by that handler, or under `commands/` by that command (see runner.ts).
 */
async function serve(
  c: Context,
  { files, site, runner, host }: ReturnType<Sites["find"]>,
  { id, base, own, send }: Served,
) {
  const path = c.req.path
    .slice(base.length)
    .split("/")
    .map((p) => decodeURIComponent(p))
    .join("/");
  const [kind, name] = [HANDLERS, COMMANDS].flatMap((k) =>
    path.startsWith(`${k}/`) ? [k, path.slice(k.length + 1)] : [],
  );
  if (kind && name !== undefined) {
    if (!own) return c.text(`${kind} run only from the site's own pages`, 403);
    if (kind === HANDLERS) return runner.handler(name, await atPermalink(c, id, base), (text) => send(id, text, host));
    if (c.req.method !== "POST" && c.req.method !== "GET") return c.text("POST runs a command, GET follows it", 405);
    const input = c.req.method === "POST" && new Uint8Array(await c.req.arrayBuffer());
    const output = await (input ? runner.command(name, input) : runner.latestRun(name));
    return c.body(output, 200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
  }
  if (!["GET", "HEAD"].includes(c.req.method)) return c.text("pages can only be read", 405);
  return page(c, files, site, path, base);
}

/** The request as if it were made at the site's permalink: its address is a key, which a handler has no use for. */
async function atPermalink(c: Context, id: string, base: string): Promise<Request> {
  const { raw } = c.req;
  if (base === sitePath(id)) return raw;
  const url = new URL(sitePath(id) + under(c, base), c.req.url);
  const body = ["GET", "HEAD"].includes(raw.method) ? undefined : await raw.arrayBuffer();
  return new Request(url, { method: raw.method, headers: raw.headers, signal: raw.signal, body });
}

/** The page at `path`: a folder's index.html, and a folder asked for without its slash sent to it with one. */
async function page(c: Context, files: SpaceFiles, site: string, path: string, base: string) {
  if (path && !path.endsWith("/") && (await files.kind(`${site}/${path}`)) === "folder")
    return c.redirect(`${base}${path.split("/").map(encodeURIComponent).join("/")}/`);
  const file = path === "" || path.endsWith("/") ? `${path}index.html` : path;
  return files.fileResponse(`${site}/${file}`, c.req.method, {
    "content-type": getMimeType(file) ?? "application/octet-stream",
    // The agent changes its site as it works: always check for the latest.
    "cache-control": "no-cache",
  });
}
