import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { buildSync } from "esbuild";
import { saveClientConfig } from "../server/src/client/config";
import { run } from "../server/src/client/run";
import { Machines } from "../server/src/machines/machines";
import { MachineSites } from "../server/src/machines/sites";
import { fakeBox } from "../server/src/machines/testing/box";
import { SITE_SANDBOX } from "../shared/src/origin";

// Browser storage for the pages of a Site on another machine (task 495): a real client serves them.

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), name)));
const freePort = () =>
  new Promise<number>((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

const PAGES: Record<string, string> = {
  // The first thing in the head reads storage, inline and from a file.
  "index.html": `<!doctype html><html><head><script>window.inline = localStorage.getItem("tab") ?? "none"</script>
<script src="first.js"></script></head><body><a href="sub/">sub</a>
<script>addEventListener("storage", (e) => (window.heard = e.key + "=" + e.newValue));</script></body></html>`,
  "first.js": `window.file = localStorage.tab ?? "none";`,
  "sub/index.html": `<!doctype html><script>window.inline = localStorage.getItem("tab")</script><p>sub</p>`,
};

let cleanup: (() => Promise<void>) | undefined;
test.afterEach(() => cleanup?.());

async function serve() {
  const program = join(temp("sites-process-"), "sites.mjs");
  buildSync({
    stdin: {
      contents: 'import { serveSites } from "./sites-process"; serveSites();',
      resolveDir: resolve("server/src/client"),
    },
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["esbuild"],
    outfile: program,
    logLevel: "warning",
    banner: { js: "import { createRequire as r } from 'node:module'; const require = r(import.meta.url);" },
  });
  const box = fakeBox();
  const sites = [randomUUID(), randomUUID()].map((space) => {
    const root = temp("sites-space-");
    for (const [name, text] of Object.entries(PAGES)) {
      mkdirSync(dirname(join(root, "site", name)), { recursive: true });
      writeFileSync(join(root, "site", name), text);
    }
    return { space, root, site: "site" };
  });
  const address = `http://127.0.0.1:${await freePort()}`;
  saveClientConfig(box.dir, {
    folders: sites.map((s) => s.root),
    terminals: false,
    sitesListen: address.slice(7),
  });
  const stop = new AbortController();
  const running = run(box.dir, { log: () => undefined, signal: stop.signal, startSites: () => fork(program) });
  const machines = new Machines(temp("sites-host-"));
  const state = { secret: "secret" };
  const host = new MachineSites({
    machines,
    on: () => sites,
    secret: () => state.secret,
    addressOf: () => address,
    deliver: async () => "taken",
  });
  machines.set("box", box.prefix);
  cleanup = async () => {
    host.close();
    machines.close();
    stop.abort();
    await running;
  };
  const addressOf = async (n = 0) => (await host.address((sites[n] as (typeof sites)[number]).space, "box")) as string;
  await expect.poll(async () => (await fetch(await addressOf()).catch(() => undefined))?.status).toBe(200);
  return { addressOf, state };
}

const read = <T>(page: Page, script: string) => page.evaluate(script) as Promise<T>;
/** Runs `script` and has the page reload itself straight after. */
const reloadAfter = (page: Page, script: string) =>
  Promise.all([page.waitForEvent("load"), page.evaluate(`${script}; location.reload()`)]);

test("pages of a Site on another machine use browser storage without knowing", async ({ context, page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
  page.on("pageerror", (e) => errors.push(e.message));
  const { addressOf, state } = await serve();
  const url = await addressOf();
  await page.goto(url);
  expect(await read(page, "[window.inline, window.file]")).toEqual(["none", "none"]);

  // As an object.
  expect(
    await read(
      page,
      `localStorage.foo = 1; localStorage.setItem("tab", "one"); sessionStorage.open = "yes";
       [localStorage.foo, "foo" in localStorage, Object.keys(localStorage), localStorage.length, localStorage.key(1),
        localStorage instanceof Storage, document.cookie, "serviceWorker" in navigator]`,
    ),
  ).toEqual(["1", true, ["foo", "tab"], 2, "tab", true, "", false]);
  // Written just before the page reloads itself.
  await reloadAfter(page, `localStorage.tab = "two"`);
  expect(await read(page, "[window.inline, window.file, sessionStorage.open]")).toEqual(["two", "two", "yes"]);

  // A sub-page has the same, and the tab's sessionStorage.
  await page.click("a");
  await page.waitForURL("**/sub/");
  expect(await read(page, "[window.inline, sessionStorage.open]")).toEqual(["two", "yes"]);
  await page.goBack();

  // Another tab: localStorage is shared and it hears of changes; sessionStorage is its own.
  const other = await context.newPage();
  await other.goto(url);
  expect(await read(other, "[localStorage.tab, sessionStorage.open ?? null]")).toEqual(["two", null]);
  await read(other, `localStorage.tab = "three"; delete localStorage.foo`);
  await expect.poll(() => read(page, "window.heard && localStorage.tab"), { timeout: 10_000 }).toBe("three");
  expect(await read(page, "Object.keys(localStorage)")).toEqual(["tab"]);

  // Written just before the tab is closed, and a big value just before a reload.
  await read(other, `localStorage.last = "word"`);
  await other.close({ runBeforeUnload: true });
  await reloadAfter(page, `localStorage.big = "x".repeat(1_000_000)`);
  await expect.poll(() => read(page, "[localStorage.big?.length, localStorage.last]")).toEqual([1_000_000, "word"]);
  expect(await read(page, `try { localStorage.more = "x".repeat(5_000_000) } catch (e) { e.name }`)).toBe(
    "QuotaExceededError",
  );

  // Another Site sees none of it, in the same tab either.
  await page.goto(await addressOf(1));
  expect(await read(page, "[localStorage.length, sessionStorage.length]")).toEqual([0, 0]);

  // Next week, at an address with a new key.
  state.secret = "another";
  await expect.poll(async () => (await fetch(await addressOf())).status, { timeout: 20_000 }).toBe(200);
  await page.goto(await addressOf());
  expect(await read(page, "localStorage.tab")).toBe("three");

  // In a frame as the Site tab's.
  await page.setContent(`<iframe sandbox="${SITE_SANDBOX}" src="${await addressOf()}"></iframe>`);
  const frame = await (await page.waitForSelector("iframe")).contentFrame();
  await expect.poll(() => frame?.evaluate("window.inline")).toBe("three");
  expect(errors).toEqual([]);
});
