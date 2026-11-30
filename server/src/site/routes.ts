import { CreateSiteRequest, SpaceId, type SpaceWithState, sitePath } from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { getMimeType } from "hono/utils/mime";
import { HostError } from "../agents/host-exec";
import { FolderError } from "../agents/registry";
import { idParam, withBody } from "../http";
import type { SpaceAgents } from "../spaces/agent";
import { DocNotFoundError } from "../spaces/docs";
import { errorResponses } from "../spaces/routes";
import type { SpaceFiles } from "../spaces/space-files";
import { SpaceNotFoundError } from "../spaces/store";
import { runHandler } from "./handlers";
import type { Sites } from "./sites";

/** Where handlers are in a site folder: a request to `handlers/<name>` runs `handlers/<name>.js`. */
const HANDLERS = "handlers";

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

/**
 * Spaces' sites at their permalinks, /site/<space id>/…: each page from the site folder, a folder's
 * index.html for the folder, and requests under `handlers/` run by that handler (see runHandler).
 * The caller puts them behind the app's login.
 */
export const siteRoutes = (sites: Sites, send: (spaceId: string, text: string) => Promise<unknown>) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof URIError) return c.text("bad path", 400);
      if (e instanceof SpaceNotFoundError || e instanceof DocNotFoundError || e instanceof FolderError)
        return c.text(e.message, 404);
      if (e instanceof HostError) return c.text(e.message, 503);
      console.error("site:", e);
      return c.text(e instanceof Error ? e.message : String(e), 500);
    })
    .all("/:id/*", async (c) => {
      const id = c.req.param("id");
      if (!SpaceId.safeParse(id).success) return c.text("there's no such space", 404);
      // The permalink without its slash: with it, so the site's own links work.
      if (c.req.path === sitePath(id).slice(0, -1)) return c.redirect(sitePath(id));
      const path = pagePath(c, id);
      const { files, site } = sites.find(id);
      if (path.startsWith(`${HANDLERS}/`)) {
        // Only from the site's own pages (or typed in): another app on this site can't run them, even with a GET.
        if (!["same-origin", "none", undefined].includes(c.req.header("sec-fetch-site")))
          return c.text("handlers run only from the site's own pages", 403);
        const file = `${site}/${path}.js`;
        if ((await files.kind(file)) !== "file") throw new DocNotFoundError(`there's no handler ${path}`);
        // The site folder as one here, so the handler's process can load it and what it imports.
        const here = await files.onThisMachine(site);
        try {
          return await runHandler(here.path, `${here.path}/${path}.js`, c.req.raw, {
            read: (p) => files.readText(p),
            write: (p, text) => files.writeText(p, text),
            list: (dir) => files.listFiles(dir),
            send: (text) => send(id, text),
          });
        } finally {
          here.done();
        }
      }
      if (!["GET", "HEAD"].includes(c.req.method)) return c.text("pages can only be read", 405);
      return page(c, files, site, path, id);
    });

/** The page's path in the site, from the request's own (each part decoded); "" for the site's top. */
function pagePath(c: Context, id: string) {
  return c.req.path
    .slice(sitePath(id).length)
    .split("/")
    .map((p) => decodeURIComponent(p))
    .join("/");
}

/** The page at `path`: a folder's index.html, and a folder asked for without its slash sent to it with one. */
async function page(c: Context, files: SpaceFiles, site: string, path: string, id: string) {
  if (path && !path.endsWith("/") && (await files.kind(`${site}/${path}`)) === "folder")
    return c.redirect(`${sitePath(id, path)}/`);
  const file = path === "" || path.endsWith("/") ? `${path}index.html` : path;
  return files.fileResponse(`${site}/${file}`, c.req.method, {
    "content-type": getMimeType(file) ?? "application/octet-stream",
    // The agent changes its site as it works: always check for the latest.
    "cache-control": "no-cache",
  });
}
