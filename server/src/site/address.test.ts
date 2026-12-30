import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";
import { FolderError } from "../agents/registry";
import { siteApp } from "../client/site-app";
import { clientWork } from "../machines/testing";
import { SpaceFolders } from "../spaces/folders";
import { SpaceStore } from "../spaces/store";
import { sitesKey, siteToken } from "./address";
import { stopCommands } from "./commands";
import { siteRoutes } from "./routes";
import { Sites } from "./sites";

afterEach(() => {
  stopCommands();
  vi.useRealTimers();
});

const THERE = "https://sites.example.com";

/** A space on the machine `box`, with a site its client serves (`app`); `get` asks Meatspace at its permalink. */
async function makeSite() {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-address-"));
  const there = realpathSync(mkdtempSync(join(tmpdir(), "meatspace-there-")));
  const work = clientWork([there]);
  const store = new SpaceStore(dir, () => ({}));
  const folders = new SpaceFolders(store, {
    attachments: join(dir, "attachments"),
    root: () => join(dir, "spaces"),
    resolveFolder: (p) => {
      if (p.startsWith("/gone")) throw new FolderError(`${p} is not under an allowed folder`);
      return p;
    },
    checkHost: () => {},
    remote: () => ({ work, root: there }),
  });
  const sites = new Sites(store, folders);
  const space = store.create({ name: "Far", settings: { host: "box", folder: { kind: "existing", path: there } } });
  await sites.create(space.id, "site");
  const secret = { now: "secret" };
  const key = (host = "box") => sitesKey(secret.now, host);
  const sent: string[] = [];
  const send = async (id: string, text: string) => sent.push(`${id}: ${text}`);
  const host: { address?: string } = { address: THERE };
  const meatspace = new Hono().route(
    "/site",
    siteRoutes(
      sites,
      async (id, name) => host.address && `${host.address}/${id}/${siteToken(key(name), id)}/`,
      () => expect.unreachable("it's the client that has its messages"),
    ),
  );
  const served = () => ({
    there: { key: key(), sites: sites.on("box") },
    folders: [there],
    attachments: "/nonexistent",
    storage: join(dir, "site-storage"),
  });
  const app = siteApp(served, send);
  const put = (path: string, text: string) => {
    mkdirSync(join(there, path, ".."), { recursive: true });
    writeFileSync(join(there, path), text);
  };
  const get = (page = "", init?: RequestInit) => meatspace.request(`/site/${space.id}/${page}`, init);
  const address = async () => (await get()).headers.get("location") as string;
  return { app, sites, store, space, secret, key, host, sent, put, get, address };
}

test("the permalink leads to an address of its own, whose pages are kept apart", async () => {
  const { app, put, get, address } = await makeSite();
  put("site/notes/index.html", "<p>notes</p>");
  const res = await get("notes/?a=b");
  expect(res.status).toBe(302);
  const to = res.headers.get("location") as string;
  expect(to).toMatch(/^https:\/\/sites\.example\.com\/.*\/notes\/\?a=b$/);
  const page = await app.request(to);
  expect(await page.text()).toBe('<script src="../.meatspace/storage.js"></script><p>notes</p>');
  const base = await address();
  expect((await app.request(`${base}notes`)).headers.get("location")).toBe(`${base.slice(THERE.length)}notes/`);
  expect((await app.request(base.slice(0, -1))).headers.get("location")).toBe(base.slice(THERE.length));
  // Names and queries that aren't plain ASCII arrive as they were asked for.
  for (const name of ["café", "日#本"]) {
    put(`site/${name}/index.html`, name);
    const asked = `${encodeURIComponent(name)}/?q=%C3%A9`;
    const there = (await get(asked)).headers.get("location") as string;
    expect(there.endsWith(`/${asked}`)).toBe(true);
    expect(await (await app.request(there)).text()).toContain(name);
    const slashless = (await app.request(there.replace(/\/\?.*/, ""))).headers.get("location") as string;
    expect(await (await app.request(THERE + slashless)).text()).toContain(name);
  }
  // Whatever it answers, a failure too.
  for (const path of [to, `${base}nope`, `${base}notes`, `${base}handlers/nope`, `${THERE}/x/y/z`, `${THERE}/`]) {
    const policy = (await app.request(path)).headers.get("content-security-policy");
    expect(policy).toMatch(/^sandbox /);
    expect(policy).not.toMatch(/allow-same-origin|allow-top-navigation/);
  }
});

test("its handlers and commands run from its pages, on its machine, and see no address or login", async () => {
  const { app, space, sent, put, get, address } = await makeSite();
  put(
    "site/handlers/h.js",
    `export default async ({ request, agent }) => {
      if (request.method === "PUT") for (let i = 0; i < 50; i++) await agent.send("hi");
      await agent.send([await request.text(), ...[...request.headers].map(([k]) => k)].join());
      return new Response(new URL(request.url).pathname + new URL(request.url).search, {
        headers: { "clear-site-data": '"*"', "content-security-policy": "none", "content-type": "text/plain" },
      });
    };`,
  );
  put("site/commands.json", JSON.stringify({ up: { run: ["tr", "a-z", "A-Z"] } }));
  const base = await address();
  const headers = { origin: "null", "sec-fetch-site": "cross-site", cookie: "a=b", "x-forwarded-access-token": "x" };
  const res = await app.request(`${base}handlers/h?q=1`, { method: "POST", body: "hi", headers });
  expect(await res.text()).toBe(`/site/${space.id}/handlers/h?q=1`);
  expect(sent).toEqual([`${space.id}: hi,content-type`]);
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  expect(res.headers.get("clear-site-data")).toBeNull();
  expect(res.headers.get("content-security-policy")).toMatch(/^sandbox /);
  // However the key is spelled.
  const spelled = base.replace(/(.)\/$/, (_, last: string) => `%${last.charCodeAt(0).toString(16)}/`);
  const again = await app.request(`${spelled}handlers/h?q=1`, { headers });
  expect(await again.text()).toBe(`/site/${space.id}/handlers/h?q=1`);
  sent.length = 1;
  // Nor can one flood its agent.
  const flood = await app.request(`${base}handlers/h`, { method: "PUT", body: "hi", headers });
  expect([flood.status, await flood.text(), sent.length]).toEqual([500, "a handler can send 20 messages at most", 21]);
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
  const fetched = await get("", { headers: { "sec-fetch-mode": "cors" } });
  expect([fetched.status, fetched.headers.get("location")]).toEqual([403, null]);
  // Not at the permalink, where the login would do.
  const direct = await get("handlers/h", { method: "POST", body: "hi" });
  expect([direct.status, sent.length]).toEqual([405, 21]);
});

test("an address holds for its own site and machine, for a week, until the password changes", async () => {
  const { app, store, space, secret, key, address } = await makeSite();
  const base = await address();
  const status = async (path = base) => (await app.request(path)).status;
  expect(await status()).toBe(200);
  const other = store.create({ name: "Other", settings: space.settings });
  expect(await status(base.replace(space.id, other.id))).toBe(403);
  expect(await status(base.replace(/.\/$/, (end) => (end === "0/" ? "1/" : "0/")))).toBe(403);
  // A later end isn't signed, and another machine's key signs nothing here.
  expect(await status(base.replace(/\d{13}/, (until) => `${Number(until) + 1}`))).toBe(403);
  expect(await status(`${THERE}/${space.id}/${siteToken(key("other"), space.id)}/`)).toBe(403);
  secret.now = "changed";
  expect(await status()).toBe(403);
  secret.now = "secret";
  store.change(space.id, { settings: { host: "elsewhere" } });
  expect(await status()).toBe(403);
  store.change(space.id, { settings: { host: "box" } });
  expect(await status()).toBe(200);
  vi.useFakeTimers({ now: Date.now() + 8 * 24 * 60 * 60_000, toFake: ["Date"] });
  expect(await status()).toBe(403);
});

test("a site on a machine without an address for its Sites says where to set it", async () => {
  const { host, get } = await makeSite();
  delete host.address;
  const res = await get();
  expect([res.status, await res.text()]).toEqual([
    404,
    'box has no address for its Sites yet. Set "Address of its Sites" in Admin › Ephemeral environments › box, then open this Site again.',
  ]);
});

test("a space whose folder its machine doesn't allow any more has no site there, and the others keep theirs", async () => {
  const { store, sites, space } = await makeSite();
  const settings = { host: "box", folder: { kind: "existing" as const, path: "/gone/x" } };
  store.change(store.create({ name: "Gone", settings }).id, { settings: { siteFolder: "site" } });
  expect(sites.on("box").map((s) => s.space)).toEqual([space.id]);
});

test("a Site's address opens only its own storage, by a tab's name in the form a page makes", async () => {
  const { app, address } = await makeSite();
  const [mine, other] = [await address(), await makeSite()];
  const theirs = await other.address();
  const storage = ".meatspace/storage";
  expect((await app.request(`${mine}${storage}`)).status).toBe(200);
  expect((await app.request(`${mine}${storage}?tab=../x`)).status).toBe(403);
  const [, , , space, token] = mine.split("/");
  const [, , , theirSpace] = theirs.split("/");
  expect((await app.request(`${THERE}/${theirSpace}/${token}/${storage}`)).status).toBe(403);
  expect((await app.request(`${THERE}/${space}/${token}x/${storage}.js`)).status).toBe(403);
});
