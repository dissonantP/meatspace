import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LinkGives, LinkSitesAddress, linkApiRoute, SpaceId } from "@meatspace/shared";
import { Hono } from "hono";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { sitesKey, siteToken, validToken } from "../site/address";
import { stopCommands } from "../site/commands";
import { siteApiRoutes } from "../site/routes";
import { Sites } from "../site/sites";
import { SpaceFolders } from "../spaces/folders";
import { SpaceStore } from "../spaces/store";
import { Links } from "./links";
import { handlerMayWrite } from "./not-written";
import { operateRoutes } from "./operate";
import type { Others } from "./others";
import { LinkSites } from "./sites";

const made: string[] = [];
const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "meatspace-link-sites-")));
  made.push(dir);
  return dir;
};
afterEach(() => stopCommands());
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const given: LinkGives = {
  spaces: "all",
  level: "full",
  items: [],
  account: false,
  loosestMode: "auto",
  terminals: false,
  workers: false,
};

async function makeSite() {
  const data = temp();
  const at = temp();
  const store = new SpaceStore(data, () => ({}));
  const folders = new SpaceFolders(store, {
    attachments: join(data, "attachments"),
    root: () => join(data, "spaces"),
    resolveFolder: (p) => p,
    checkHost: () => {},
    remote: () => {
      throw new Error("there's no other machine here");
    },
  });
  const sites = new Sites(store, folders);
  const space = store.create({ name: "Here", settings: { folder: { kind: "existing", path: at } } });
  await sites.create(space.id, "site");
  const links = new Links(data);
  const link = links.add({ name: "laptop", way: { kind: "accept", key: "ssh-ed25519 A" }, peer: "p1", gives: given });
  const secret = { now: "secret" };
  const sent: [string, string, string][] = [];
  /** As the machine of a link that came with one being isolated. */
  const machine = { isolated: false, gone: false };
  const linkSites = new LinkSites({
    links,
    full: (id) => !machine.isolated && links.get(id)?.gives.level === "full",
    connected: () => !machine.gone,
    sites,
    handlerMayWrite: (id, path) => handlerMayWrite(sites.around(id), id, path),
    secret: () => secret.now,
    send: async (...message) => sent.push(message),
    dataDir: data,
  });
  const served = new Hono().route("/linked-site", linkSites.app());
  const put = (path: string, text: string) => {
    mkdirSync(join(at, path, ".."), { recursive: true });
    writeFileSync(join(at, path), text);
  };
  const address = (of = link.id, id: string = space.id) => linkSites.address(of, id).path;
  const change = (gives: Partial<LinkGives>) => links.change(link.id, { gives: { ...link.gives, ...gives } });
  const status = async (path: string) => (await served.request(path)).status;
  return {
    data,
    store,
    sites,
    space,
    links,
    link,
    machine,
    secret,
    sent,
    linkSites,
    served,
    put,
    address,
    change,
    status,
    at,
  };
}

test("the address serves the site, sandboxed, with its handlers, commands and storage, to whoever has it", async () => {
  const { space, link, sent, served, put, address, data } = await makeSite();
  put(
    "site/handlers/note.js",
    "export default async ({ request, agent }) => { await agent.send(await request.text()); return new Response('ok') }",
  );
  put("site/commands.json", '{ "say": { "run": ["cat"] } }');
  put("secret.txt", "not the site's");
  const base = address();
  expect(base.startsWith(`/linked-site/${link.id}/${space.id}/`)).toBe(true);
  const page = await served.request(base);
  expect(page.status).toBe(200);
  expect(page.headers.get("content-security-policy")).toMatch(/^sandbox /);
  expect(page.headers.get("content-security-policy")).not.toContain("allow-same-origin");
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  expect(page.headers.get("access-control-allow-origin")).toBe("*");
  expect(await page.text()).toContain('<script src=".meatspace/storage.js"></script>');
  expect((await served.request(`${base}handlers/note`, { method: "POST", body: "clicked" })).status).toBe(200);
  expect(sent).toEqual([[link.id, space.id, "clicked"]]);
  const ran = await served.request(`${base}commands/say`, { method: "POST", body: "heard" });
  expect(await ran.text()).toContain("heard");
  const change = { page: "a", seq: 1, clear: false, changes: [["k", "v"]] };
  await served.request(`${base}.meatspace/storage`, { method: "POST", body: JSON.stringify(change) });
  expect(await (await served.request(`${base}.meatspace/storage.js`)).text()).toContain('["k","v"]');
  expect(existsSync(join(data, "link-site-storage", link.id, `${space.id}.json`))).toBe(true);
  // Nothing of the space outside the site's folder.
  for (const out of ["..%2Fsecret.txt", "%2E%2E%2Fsecret.txt", "handlers/..%2F..%2Fsecret"]) {
    const res = await served.request(base + out);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("not the site's");
  }
  expect((await served.request("/linked-site/nothing")).status).toBe(404);
});

test("a key is for one link and one space, and no machine's key signs one", async () => {
  const { store, sites, links, link, secret, space, address, status, linkSites } = await makeSite();
  const other = store.create({ name: "Other", settings: {} });
  await sites.create(other.id, "site");
  const second = links.add({ name: "other", way: { kind: "accept", key: "ssh-ed25519 B" }, peer: "p2", gives: given });
  const token = address().split("/")[4] as string;
  expect(await status(address())).toBe(200);
  expect(await status(`/linked-site/${second.id}/${space.id}/${token}/`)).toBe(403);
  expect(await status(`/linked-site/${link.id}/${other.id}/${token}/`)).toBe(403);
  for (const host of [link.id, `link ${link.id}`, "box"]) {
    const forged = siteToken(sitesKey(secret.now, host), space.id);
    expect(await status(`/linked-site/${link.id}/${space.id}/${forged}/`)).toBe(403);
    expect(validToken(sitesKey(secret.now, host), space.id, token)).toBe(false);
  }
  const before = address();
  secret.now = "another password's";
  expect(await status(before)).toBe(403);
  expect(linkSites.address(second.id, other.id).path).toContain(second.id);
});

test("an address ends when the link gives less, and stays ended when it gives it again", async () => {
  const of = await makeSite();
  const { space, link, links, address, change, status } = of;
  const ends = async (narrow: () => unknown, widen: () => unknown) => {
    const before = address();
    expect(await status(before)).toBe(200);
    narrow();
    for (const path of ["", ".meatspace/storage.js", ".meatspace/storage", "handlers/x", "commands/x"])
      expect(await status(before + path)).toBe(403);
    expect(() => address()).toThrow();
    widen();
    expect(await status(before)).toBe(403);
    expect(await status(address())).toBe(200);
  };
  await ends(
    () => change({ level: "chat-only" }),
    () => change({ level: "full" }),
  );
  await ends(
    () => change({ spaces: [] }),
    () => change({ spaces: [SpaceId.parse(space.id)] }),
  );
  await ends(
    () => links.change(link.id, { on: false }),
    () => links.change(link.id, { on: true }),
  );
  const { machine, linkSites } = of;
  await ends(
    () => {
      machine.isolated = true;
      linkSites.end();
    },
    () => {
      machine.isolated = false;
      linkSites.end();
    },
  );
  await ends(
    () => links.hostChanged(link.id),
    () => links.approve(link.id),
  );
  // A space added to what's shown takes nothing away.
  const open = address();
  change({ spaces: "all" });
  expect(await status(open)).toBe(200);
  links.remove(link.id);
  expect(await status(open)).toBe(403);
});

test("another Meatspace at the other end gets neither the addresses nor the storage of the one before", async () => {
  const { link, links, address, served, status, data } = await makeSite();
  const base = address();
  const body = JSON.stringify({ page: "a", seq: 1, clear: false, changes: [["k", "v"]] });
  await served.request(`${base}.meatspace/storage`, { method: "POST", body });
  links.pin(link.id, "another");
  expect(await status(base)).toBe(403);
  links.approve(link.id);
  links.change(link.id, { gives: given });
  expect(await status(base)).toBe(403);
  expect(existsSync(join(data, "link-site-storage", link.id))).toBe(false);
});

test("a command's output stops being sent once the link doesn't let it", async () => {
  const { put, address, served, change } = await makeSite();
  put("site/commands.json", '{ "wait": { "run": ["sh", "-c", "echo began; sleep 30"] } }');
  const res = await served.request(`${address()}commands/wait`, { method: "POST", body: "" });
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("began");
  const rest = reader.read().then(
    ({ done }) => done,
    () => true,
  );
  change({ level: "chat-only" });
  expect(await rest).toBe(true);
});

test("a space on another machine has no Site over a link", async () => {
  const { store, address, link } = await makeSite();
  const far = store.create({ name: "Far", settings: { host: "box" } });
  expect(() => address(link.id, far.id)).toThrow();
});

test("only a linked Meatspace's user is given a key here: not this one's user or agents", async () => {
  const { sites, linkSites, space, link } = await makeSite();
  const app = new Hono<{ Variables: { linkUser: string } }>()
    .use(async (c, next) => {
      const of = (c.env as { linkUser?: string } | undefined)?.linkUser;
      if (of) c.set("linkUser", of);
      await next();
    })
    .route(
      "/api/spaces",
      siteApiRoutes(sites, () => ({ state: "idle", newUpdates: false }), linkSites),
    );
  const path = `/api/spaces/${space.id}/site`;
  expect((await app.request(path)).status).toBe(404);
  const res = await app.fetch(new Request(`http://link${path}`), { linkUser: link.id });
  expect(await res.json()).toEqual({ path: expect.stringContaining(`/linked-site/${link.id}/`) });
  expect(linkApiRoute("GET", `spaces/${space.id}/site`)?.guard).toBe("site");
});

test("the asking side opens a path at the address its user typed, and nothing else the other says", async () => {
  const space = "11111111-1111-4111-8111-111111111111";
  const token = `123-${"a".repeat(64)}`;
  const answer = { path: "" };
  const address: { now: string | undefined } = { now: undefined };
  const call = vi.fn(async () => ({ answer: Response.json(answer), name: "server" }));
  const routes = operateRoutes({
    call,
    sitesAddress: () => address.now,
  } as unknown as Others);
  const app = new Hono().route("/api/linked", routes);
  const ask = async () => app.request(`/api/linked/l1/api/spaces/${space}/site`);
  // Asked all the same, so a Site that can't be opened at all says so; no address comes of it.
  answer.path = `/linked-site/l1/${space}/${token}/`;
  expect(await (await ask()).json()).toEqual({});
  address.now = "https://there.example.com";
  answer.path = `/linked-site/l1/${space}/${token}/`;
  expect(await (await ask()).json()).toEqual({ url: `https://there.example.com${answer.path}` });
  for (const path of [
    `@evil.example.com/linked-site/l1/${space}/${token}/`,
    `.evil.example.com/linked-site/l1/${space}/${token}/`,
    `//evil.example.com/`,
    `/linked-site/l1/${space}/${token}/../../../api/`,
    `/linked-site/l1/22222222-2222-4222-8222-222222222222/${token}/`,
    "/api/linked",
  ]) {
    answer.path = path;
    const res = await ask().catch(() => undefined);
    expect(res?.status ?? 500).toBeGreaterThanOrEqual(400);
    expect(await res?.text()).not.toContain("there.example.com/linked-site");
  }
});

/** A body that isn't sent until `send`. */
function heldBody(text: string) {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start: (c) => {
      out = c;
    },
  });
  // With its length, as a browser says it: nothing reads it on the way to the route.
  const init = { method: "POST", body, duplex: "half", headers: { "content-length": String(text.length) } };
  const send = () => {
    out.enqueue(new TextEncoder().encode(text));
    out.close();
  };
  return { init, send };
}

test("a request whose body comes in after access is lowered does nothing", async () => {
  const { put, address, served, change, sent, data, link } = await makeSite();
  put("site/handlers/note.js", "export default async ({ agent }) => { await agent.send('ran') }");
  put("site/commands.json", '{ "mark": { "run": ["touch", "marked"] } }');
  const kept = JSON.stringify({ page: "a", seq: 1, clear: false, changes: [["k", "v"]] });
  const base = address();
  for (const [path, text] of [
    ["commands/mark", "go"],
    ["handlers/note", "go"],
    [".meatspace/storage", kept],
  ] as const) {
    change({ level: "full" });
    const { init, send } = heldBody(text);
    const answer = served.request(address() + path, init as RequestInit);
    await new Promise((resolve) => setTimeout(resolve, 20));
    change({ level: "chat-only" });
    send();
    expect((await answer).status).toBe(403);
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(sent).toEqual([]);
  expect(existsSync(join(data, "..", "marked"))).toBe(false);
  expect(existsSync(join(data, "link-site-storage", link.id))).toBe(false);
  expect((await served.request(base)).status).toBe(403);
});

test("another Meatspace turning up on a link nothing is approved for starts with nothing", async () => {
  const { link, links, address, served, status, data } = await makeSite();
  const base = address();
  const body = JSON.stringify({ page: "a", seq: 1, clear: false, changes: [["k", "v"]] });
  await served.request(`${base}.meatspace/storage`, { method: "POST", body });
  links.replaced(link.id, "another");
  expect(await status(base)).toBe(403);
  expect(existsSync(join(data, "link-site-storage", link.id))).toBe(false);
});

test("a body over the limit isn't taken", async () => {
  const { put, address, served } = await makeSite();
  put("site/commands.json", '{ "say": { "run": ["cat"] } }');
  const res = await served.request(`${address()}commands/say`, {
    method: "POST",
    body: "",
    headers: { "content-length": String(33 * 1024 * 1024) },
  });
  expect(res.status).toBe(413);
});

test("a handler run over a link writes its data, never what runs or has programs run", async () => {
  const { store, sites, space, put, address, served, at } = await makeSite();
  put(
    "site/handlers/write.js",
    "export default async ({ request, files }) => { await files.write(await request.text(), 'x'); return new Response('ok') }",
  );
  const other = store.create({
    name: "Inner",
    settings: { folder: { kind: "existing", path: join(at, "inner") } },
  });
  mkdirSync(join(at, "inner"));
  await sites.create(other.id, "pages");
  symlinkSync(join(at, "site/index.html"), join(at, "site/data.txt"));
  const write = async (path: string) =>
    (await served.request(`${address()}handlers/write`, { method: "POST", body: path })).status;
  for (const path of ["notes.txt", "site/data.json", "site/entries/one.md", "scripts/build.sh"])
    expect([path, await write(path)]).toEqual([path, 200]);
  for (const path of [
    "commands.json",
    "site/commands.json",
    ".claude/settings.json",
    ".git/config",
    "site/index.html",
    "site/new.svg",
    "site/app.js",
    "site/handlers/more.js",
    "SITE/Index.HTML",
    "site/data.txt",
    "inner/pages/data.json",
  ])
    expect([path, await write(path)]).toEqual([path, 500]);
  expect(space.id).toBeTruthy();
});

test("an address isn't answered while the other end isn't there, and is again once it's back", async () => {
  const { machine, address, status, put, served } = await makeSite();
  put("site/commands.json", '{ "wait": { "run": ["sh", "-c", "echo began; sleep 30"] } }');
  const base = address();
  const res = await served.request(`${base}commands/wait`, { method: "POST", body: "" });
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  await reader.read();
  const rest = reader.read().then(
    ({ done }) => done,
    () => true,
  );
  // Gone, with nothing about the link changed here.
  machine.gone = true;
  expect(await rest).toBe(true);
  expect(await status(base)).toBe(403);
  expect((await served.request(`${base}commands/wait`, { method: "POST", body: "" })).status).toBe(403);
  expect(() => address()).toThrow();
  machine.gone = false;
  expect(await status(base)).toBe(200);
});

test("the address the user types for Sites may be written in capitals", () => {
  expect(LinkSitesAddress.parse(" HTTPS://There.example.com:8443/ ")).toBe("https://there.example.com:8443");
  expect(LinkSitesAddress.safeParse("https://there.example.com/path").success).toBe(false);
});
