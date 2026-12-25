import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";
import { clientWork } from "../machines/testing";
import { SpaceFolders } from "../spaces/folders";
import { SpaceStore } from "../spaces/store";
import { SiteAddresses } from "./address";
import { stopCommands } from "./commands";
import { siteRoutes, siteViewRoutes } from "./routes";
import { Sites } from "./sites";

afterEach(() => {
  stopCommands();
  vi.useRealTimers();
});

/** A space on the machine `box`, which has a client, with a site there; `get` asks at its permalink. */
async function makeSite() {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-address-"));
  const there = realpathSync(mkdtempSync(join(tmpdir(), "meatspace-there-")));
  const work = clientWork([there]);
  const store = new SpaceStore(dir, () => ({}));
  const folders = new SpaceFolders(store, {
    attachments: join(dir, "attachments"),
    root: () => join(dir, "spaces"),
    resolveFolder: (p) => p,
    checkHost: () => {},
    remote: () => ({ work, root: there }),
  });
  const sites = new Sites(store, folders);
  const space = store.create({ name: "Far", settings: { host: "box", folder: { kind: "existing", path: there } } });
  await sites.create(space.id, "site");
  const secret = { now: "secret" };
  const addresses = new SiteAddresses(() => secret.now);
  const sent: string[] = [];
  const send = async (id: string, text: string) => sent.push(`${id}: ${text}`);
  const app = new Hono()
    .route("/site", siteRoutes(sites, addresses, send))
    .route("/site-view", siteViewRoutes(sites, addresses, send));
  const put = (path: string, text: string) => {
    mkdirSync(join(there, path, ".."), { recursive: true });
    writeFileSync(join(there, path), text);
  };
  const get = (page = "") => app.request(`/site/${space.id}/${page}`);
  const address = async () => (await get()).headers.get("location") as string;
  return { app, store, space, secret, sent, put, get, address };
}

test("the permalink leads to an address of its own, whose pages are kept apart", async () => {
  const { app, put, get, address } = await makeSite();
  put("site/notes/index.html", "<p>notes</p>");
  const res = await get("notes/?a=b");
  expect(res.status).toBe(302);
  const to = res.headers.get("location") as string;
  expect(to).toMatch(/^\/site-view\/.*\/notes\/\?a=b$/);
  const page = await app.request(to);
  expect(await page.text()).toBe("<p>notes</p>");
  const base = await address();
  expect((await app.request(`${base}notes`)).headers.get("location")).toBe(`${base}notes/`);
  // Names and queries that aren't plain ASCII arrive as they were asked for.
  for (const name of ["café", "日#本"]) {
    put(`site/${name}/index.html`, name);
    const asked = `${encodeURIComponent(name)}/?q=%C3%A9`;
    const there = (await get(asked)).headers.get("location") as string;
    expect(there.endsWith(`/${asked}`)).toBe(true);
    expect(await (await app.request(there)).text()).toBe(name);
    const slashless = (await app.request(there.replace(/\/\?.*/, ""))).headers.get("location") as string;
    expect(await (await app.request(slashless)).text()).toBe(name);
  }
  // Whatever it answers, a failure too.
  for (const path of [to, `${base}nope`, `${base}notes`, `${base}handlers/nope`, "/site-view/x/y/z"]) {
    const policy = (await app.request(path)).headers.get("content-security-policy");
    expect(policy).toMatch(/^sandbox /);
    expect(policy).not.toMatch(/allow-same-origin|allow-top-navigation/);
  }
});

test("its handlers and commands run from its pages, on its machine, and see no address or login", async () => {
  const { app, space, sent, put, address } = await makeSite();
  put(
    "site/handlers/h.js",
    `export default async ({ request, agent }) => {
      await agent.send(await request.text());
      return new Response(new URL(request.url).pathname + new URL(request.url).search, {
        headers: { "clear-site-data": '"*"', "content-security-policy": "none", "content-type": "text/plain" },
      });
    };`,
  );
  put("site/commands.json", JSON.stringify({ up: { run: ["tr", "a-z", "A-Z"] } }));
  const base = await address();
  const headers = { origin: "null", "sec-fetch-site": "cross-site", cookie: "a=b" };
  const res = await app.request(`${base}handlers/h?q=1`, { method: "POST", body: "hi", headers });
  expect(await res.text()).toBe(`/site/${space.id}/handlers/h?q=1`);
  expect(sent).toEqual([`${space.id}: hi`]);
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  expect(res.headers.get("clear-site-data")).toBeNull();
  expect(res.headers.get("content-security-policy")).toMatch(/^sandbox /);
  const ran = await app.request(`${base}commands/up`, { method: "POST", body: "hi", headers });
  expect(await ran.text()).toBe('{"stdout":"HI"}\n{"exit":0}\n');
  // What a browser asks before a page posts JSON.
  const ask = {
    origin: "null",
    "access-control-request-method": "POST",
    "access-control-request-headers": "content-type",
  };
  const may = await app.request(`${base}handlers/h`, { method: "OPTIONS", headers: ask });
  expect([may.status, may.headers.get("access-control-allow-headers")]).toEqual([204, "content-type"]);
  // Another site's page can open it, but not read its address.
  const fetched = await app.request(`/site/${space.id}/`, { headers: { "sec-fetch-mode": "cors" } });
  expect([fetched.status, fetched.headers.get("location")]).toEqual([403, null]);
  // Not at the permalink, where the login would do.
  const direct = await app.request(`/site/${space.id}/handlers/h`, { method: "POST", body: "hi" });
  expect([direct.status, sent.length]).toEqual([405, 1]);
});

test("an address holds for its own site and machine, for a week, until the password changes", async () => {
  const { app, store, space, secret, address } = await makeSite();
  const base = await address();
  const status = async (path = base) => (await app.request(path)).status;
  expect(await status()).toBe(200);
  const other = store.create({ name: "Other", settings: space.settings });
  expect(await status(base.replace(space.id, other.id))).toBe(403);
  expect(await status(base.replace(/.\/$/, (end) => (end === "0/" ? "1/" : "0/")))).toBe(403);
  // A bookmark goes back through the login for a new one, a page's own request can't.
  secret.now = "changed";
  expect(await status()).toBe(403);
  const opened = await app.request(`${base}notes/?a`, { headers: { "sec-fetch-mode": "navigate" } });
  expect(opened.headers.get("location")).toBe(`/site/${space.id}/notes/?a`);
  secret.now = "secret";
  store.change(space.id, { settings: { host: "elsewhere" } });
  expect(await status()).toBe(403);
  store.change(space.id, { settings: { host: "local" } });
  expect(await status()).toBe(403);
  store.change(space.id, { settings: { host: "box" } });
  expect(await status()).toBe(200);
  vi.useFakeTimers({ now: Date.now() + 8 * 24 * 60 * 60_000, toFake: ["Date"] });
  expect(await status()).toBe(403);
});
