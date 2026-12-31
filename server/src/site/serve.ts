import { sitePath } from "@meatspace/shared";
import type { Context, ErrorHandler } from "hono";
import { getMimeType } from "hono/utils/mime";
import { HostError } from "../agents/host-exec";
import { FolderError } from "../agents/registry";
import { DocNotFoundError } from "../spaces/docs";
import type { SpaceFiles } from "../spaces/space-files";
import { CommandBusyError } from "./commands";
import type { SiteRunner } from "./runner";

// How a Site is served, by Meatspace for one on its own machine (routes.ts) and by the client for one on its machine
// (../client/site-app.ts).

/** Where handlers are in a site folder: a request to `handlers/<name>` runs `handlers/<name>.js`. */
const HANDLERS = "handlers";
/** A request to `commands/<name>` runs what the site's commands.json lists under that name (see commands.ts). */
const COMMANDS = "commands";

/** The request's headers an isolated Site's handler gets: others can hold a login, that of a proxy in front, say. */
const PASSED_ON = ["accept", "accept-language", "content-type", "user-agent"];

/** The headers of its answer a page can use: others say things about the whole address, such as to clear its cookies. */
const PASSED_BACK = [
  "cache-control",
  "content-disposition",
  "content-language",
  "content-type",
  "etag",
  "expires",
  "last-modified",
  "location",
  "retry-after",
];

/** What one request to an isolated Site's handler may tell its agent, and how long the handler may take. */
const MOST_MESSAGES = 20;
const HANDLER_MS = 5 * 60_000;

export const siteErrors: ErrorHandler = (e, c) => {
  if (e instanceof URIError) return c.text("bad path", 400);
  if (e instanceof DocNotFoundError || e instanceof FolderError) return c.text(e.message, 404);
  if (e instanceof CommandBusyError) return c.text(e.message, 409);
  if (e instanceof HostError) return c.text(e.message, 503);
  console.error("site:", e);
  return c.text(e instanceof Error ? e.message : String(e), 500);
};

/** What's asked for under `base`, with its query, as it was asked: Hono's own path is partly decoded. */
export function under(c: Context, base: string): string {
  const { pathname, search } = new URL(c.req.url);
  // By its parts, as those of the base may have been asked for in another spelling.
  return (
    pathname
      .split("/")
      .slice(base.split("/").length - 1)
      .join("/") + search
  );
}

/** A space's site: its files, its folder in them, and what runs for it. */
export type ServedSite = { files: SpaceFiles; site: string; runner: SiteRunner };

export type Serving = {
  /** The space's id. */
  id: string;
  /** The site's address. */
  base: string;
  /** Whether its own page asks. */
  own: boolean;
  /** Its pages are kept apart, at an address that's a key (see address.ts). */
  isolated?: boolean;
  /** Gives the space's agent a handler's message. */
  send: (text: string) => Promise<unknown>;
  /** The refusal, if the address has stopped working since the request began: asked once its body is in. */
  still?: () => Response | undefined;
};

/**
 * Answers a request to the site served at `base`: each page from the site folder, a folder's index.html for the
 * folder, and requests under `handlers/` by that handler, or under `commands/` by that command (see runner.ts).
 */
export async function serveSite(c: Context, { files, site, runner }: ServedSite, serving: Serving) {
  const { base, own, isolated, send } = serving;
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
    if (kind === HANDLERS)
      return isolated ? isolatedHandler(c, runner, name, serving) : runner.handler(name, c.req.raw, send);
    if (c.req.method !== "POST" && c.req.method !== "GET") return c.text("POST runs a command, GET follows it", 405);
    const input = c.req.method === "POST" && new Uint8Array(await c.req.arrayBuffer());
    const refused = serving.still?.();
    if (refused) return refused;
    const output = await (input ? runner.command(name, input) : runner.latestRun(name));
    return c.body(output, 200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
  }
  if (!["GET", "HEAD"].includes(c.req.method)) return c.text("pages can only be read", 405);
  return page(c, files, site, path, base);
}

/** Runs the handler on the request as if it were made at the site's permalink: its address is a key, which a handler has no use for. */
async function isolatedHandler(c: Context, runner: SiteRunner, name: string, { id, base, send, still }: Serving) {
  const { raw } = c.req;
  const request = new Request(new URL(sitePath(id) + under(c, base), c.req.url), {
    method: raw.method,
    headers: [...raw.headers].filter(([k]) => PASSED_ON.includes(k)),
    signal: AbortSignal.any([raw.signal, AbortSignal.timeout(HANDLER_MS)]),
    ...(!["GET", "HEAD"].includes(raw.method) && { body: await raw.arrayBuffer() }),
  });
  const refused = still?.();
  if (refused) return refused;
  let sent = 0;
  const { status, headers, body } = await runner.handler(name, request, async (text) => {
    if (++sent > MOST_MESSAGES) throw new Error(`a handler can send ${MOST_MESSAGES} messages at most`);
    await send(text);
  });
  return new Response(body, { status, headers: [...headers].filter(([k]) => PASSED_BACK.includes(k)) });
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
