import { type Context, Hono } from "hono";
import { buildEditorPage } from "./editor-page";

type EditorPage = Awaited<ReturnType<typeof buildEditorPage>>;

/**
 * What the editor's page may do: run its own two scripts, in an origin of its own, so it can't reach
 * the App's cookie, API or storage, and can't fetch from or post to anywhere. It talks to the page
 * that frames it (./editor-bridge.js).
 */
const policy = (scriptHashes: string[]) =>
  [
    "default-src 'none'",
    `script-src ${scriptHashes.join(" ")}`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    "frame-ancestors 'self'",
    "sandbox allow-scripts",
  ].join("; ");

/** The page, compressed for whoever takes that, or only that it hasn't changed. */
function send(c: Context, page: EditorPage) {
  const headers: Record<string, string> = {
    "content-security-policy": policy(page.scriptHashes),
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    vary: "accept-encoding",
    etag: page.etag,
  };
  if (c.req.header("if-none-match") === page.etag) return c.body(null, 304, headers);
  if (!c.req.header("accept-encoding")?.includes("gzip")) return c.body(page.html, 200, headers);
  return c.body(new Uint8Array(page.gzip), 200, { ...headers, "content-encoding": "gzip" });
}

/**
 * The editor at /flow-editor/, without a login: it's a public package's code with nothing of the
 * user's in it. The page is put together when first asked for, then kept.
 */
export function flowEditorRoutes() {
  let built: Promise<EditorPage> | undefined;
  const page = () => {
    built ??= buildEditorPage().catch((e) => {
      built = undefined;
      throw e;
    });
    return built;
  };
  return new Hono()
    .get("/flow-editor/", async (c) => send(c, await page()))
    .all("/flow-editor/*", (c) => c.text("not found", 404));
}
