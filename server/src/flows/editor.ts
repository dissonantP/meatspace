import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

/** The editor's prebuilt UI, as CC Workflow Studio publishes it (MIT; its licence comes with the package). */
const editorDir = () => {
  const require = createRequire(import.meta.url);
  // The package only exports its entry, `dist/index.js`, which the UI is beside.
  return join(dirname(require.resolve("@cc-wf-studio/cli")), "webview");
};

/**
 * What the editor's page may do: run its own scripts, in an origin of its own, so it can't reach
 * the App's cookie, API or storage, and can't fetch from or post to anywhere. It talks to the page
 * that frames it (web/public/flow-editor-bridge.js).
 */
const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "frame-ancestors 'self'",
  "sandbox allow-scripts",
].join("; ");

/**
 * The editor under /flow-editor, without a login: it's a public package's files with nothing of the
 * user's in them, and its sandboxed page couldn't send the cookie for them anyway (hence the CORS header).
 */
export function flowEditorRoutes() {
  const root = editorDir();
  const page = readFileSync(join(root, "index.html"), "utf8").replace(
    '<script type="module"',
    '<script src="/flow-editor-bridge.js"></script>\n    <script type="module"',
  );
  return new Hono()
    .use("/flow-editor/*", async (c, next) => {
      await next();
      c.header("access-control-allow-origin", "*");
      c.header("x-content-type-options", "nosniff");
    })
    .get("/flow-editor/", (c) => c.html(page, 200, { "content-security-policy": POLICY, "cache-control": "no-cache" }))
    .use("/flow-editor/assets/*", serveStatic({ root, rewriteRequestPath: (p) => p.replace(/^\/flow-editor/, "") }))
    .all("/flow-editor/*", (c) => c.text("not found", 404));
}
