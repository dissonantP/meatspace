import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { build, type Plugin } from "esbuild";
import { HOLDS_TEXT_SCRIPT } from "../site/holds-text";

const require = createRequire(import.meta.url);
/** The editor's prebuilt UI, as CC Workflow Studio publishes it (MIT). */
const cli = () => {
  // The package only exports its entry, `dist/index.js`, which the UI and licence are beside.
  const dist = dirname(require.resolve("@cc-wf-studio/cli"));
  return { webview: join(dist, "webview"), licence: join(dist, "..", "LICENSE") };
};
/** By the package's name, so it's found from the source and from the bundled server alike. */
const ours = (name: string) =>
  readFile(join(dirname(require.resolve("@meatspace/server/package.json")), "src/flows", name), "utf8");

/** The App's typeface, carried in the page: the frame can't ask for it. */
async function font() {
  const file = require.resolve("@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2");
  const data = (await readFile(file)).toString("base64");
  return `@font-face{font-family:"Archivo Variable";font-weight:100 900;src:url(data:font/woff2;base64,${data}) format("woff2")}`;
}

/** Vite's lazy chunks name what to preload; in one file there is nothing to, and asking would be refused. */
const withoutPreloads: Plugin = {
  name: "without-preloads",
  setup: ({ onLoad }) =>
    onLoad({ filter: /\.js$/ }, async ({ path }) => ({
      contents: (await readFile(path, "utf8")).replace(/__vite__mapDeps\(\[[\d,]*\]\)/g, () => "[]"),
    })),
};

/**
 * Code as the text of an inline <script> or <style>: nothing in it may end the element, or start an
 * HTML comment (which changes where a script ends). The page's hashes are of this text.
 */
const inlined = (code: string) =>
  code
    .replace(/\r\n?/g, "\n")
    .replace(/<\/(script|style)/gi, (_, tag: string) => `<\\/${tag}`)
    .replaceAll("<!--", () => "\\x3C!--");

const sha256 = (text: string) => createHash("sha256").update(text).digest("base64");

/**
 * The editor as one page that asks for nothing more: its sandboxed frame has an origin of its own,
 * so whatever it asked for would go without the login cookie, and a login proxy would refuse it.
 */
export async function buildEditorPage() {
  const { webview, licence } = cli();
  const bundle = await build({
    entryPoints: [join(webview, "assets/main2.js")],
    bundle: true,
    format: "esm",
    minify: true,
    write: false,
    logLevel: "silent",
    plugins: [withoutPreloads],
  });
  const [own, steps, look] = await Promise.all(["editor-bridge.js", "editor-steps.js", "editor-look.css"].map(ours));
  const bridge = inlined(`${own}\n${steps}\n${HOLDS_TEXT_SCRIPT}`);
  const editor = inlined(bundle.outputFiles[0]?.text ?? "");
  const theirs = await readFile(join(webview, "assets/main.css"), "utf8");
  const style = inlined(`${theirs}\n${await font()}\n${look}`);
  // The bridge first: a classic script runs where it stands, the module once the page is parsed.
  const html = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `<!--\n${await readFile(licence, "utf8")}-->`,
    "<title>CC Workflow Studio</title>",
    `<script>${bridge}</script>`,
    `<script type="module">${editor}</script>`,
    `<style>${style}</style>`,
    '</head><body><div id="root"></div></body></html>',
  ].join("\n");
  return {
    html,
    gzip: gzipSync(html, { level: 9 }),
    etag: `W/"${sha256(html)}"`,
    scriptHashes: [bridge, editor].map((code) => `'sha256-${sha256(code)}'`),
  };
}
