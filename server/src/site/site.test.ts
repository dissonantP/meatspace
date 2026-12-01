import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { SpaceFolders } from "../spaces/folders";
import { SpaceStore } from "../spaces/store";
import { siteRoutes } from "./routes";
import { Sites } from "./sites";

/** Where the space's folder is: on this machine, or on a host whose command prefix (`env`) runs its commands here. */
type Where = "here" | "on another host";

const options = (dir: string) => ({
  attachments: join(dir, "attachments"),
  root: () => join(dir, "spaces"),
  resolveFolder: (p: string) => p,
  checkHost: () => {},
  remote: () => ({ prefix: ["env"], root: dir }),
});

/** A space with a site (`site/` made by Create site) and the routes serving it; `sent` has what handlers sent its agent. */
async function makeSite(where: Where) {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-site-"));
  const store = new SpaceStore(dir, () => ({}));
  const folders = new SpaceFolders(store, options(dir));
  const sites = new Sites(store, folders);
  const far = join(dir, "far");
  if (where !== "here") mkdirSync(far);
  const space =
    where === "here"
      ? store.create({ name: "Garden" })
      : store.create({ name: "Garden", settings: { host: "far", folder: { kind: "existing", path: far } } });
  await sites.create(space.id, "site");
  const folder = where === "here" ? folders.ensure(space.id) : far;
  const sent: string[] = [];
  const app = new Hono().route(
    "/site",
    siteRoutes(sites, async (id, text) => {
      sent.push(`${id}: ${text}`);
    }),
  );
  const get = (path: string, init?: RequestInit) => app.request(`/site/${space.id}/${path}`, init);
  const handler = (name: string, source: string) => {
    mkdirSync(join(folder, "site/handlers"), { recursive: true });
    writeFileSync(join(folder, "site/handlers", `${name}.js`), source);
  };
  return { dir, store, sites, space, folder, sent, app, get, handler };
}

describe.each<Where>(["here", "on another host"])("a site %s", (where) => {
  test("Create site makes the folder with a first page, and the permalink serves it", async () => {
    const { get, space, store } = await makeSite(where);
    expect(store.get(space.id).settings.siteFolder).toBe("site");
    const res = await get("");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("<h1>Garden</h1>");
  });

  test("Create site uses a folder already there and keeps its files; a file in the way is refused", async () => {
    const { sites, space, folder } = await makeSite(where);
    writeFileSync(join(folder, "site/index.html"), "mine");
    writeFileSync(join(folder, "notes"), "x");
    await sites.create(space.id, "site");
    expect(readFileSync(join(folder, "site/index.html"), "utf8")).toBe("mine");
    await expect(sites.create(space.id, "notes")).rejects.toThrow("not a folder");
    await sites.create(space.id, "web/site");
    expect(existsSync(join(folder, "web/site/index.html"))).toBe(true);
  });

  test("a default site/ folder with an index.html already there becomes the site without Create site", async () => {
    const { sites, space, store } = await makeSite(where);
    store.change(space.id, { settings: { siteFolder: null as never } });
    expect((await sites.adopt(space.id))?.settings.siteFolder).toBe("site");
    expect(await sites.adopt(space.id)).toBeUndefined();
  });

  test("sub-pages, a folder's index.html, and a folder or the permalink without its slash sent to it with one", async () => {
    const { app, get, folder, space } = await makeSite(where);
    mkdirSync(join(folder, "site/notes"));
    writeFileSync(join(folder, "site/notes/index.html"), "<p>notes</p>");
    writeFileSync(join(folder, "site/style.css"), "p {}");
    expect(await (await get("notes/")).text()).toBe("<p>notes</p>");
    const css = await get("style.css");
    expect(css.headers.get("content-type")).toContain("text/css");
    const bare = await app.request(`/site/${space.id}`);
    expect(bare.status).toBe(302);
    expect(bare.headers.get("location")).toBe(`/site/${space.id}/`);
    const moved = await get("notes");
    expect(moved.status).toBe(302);
    expect(moved.headers.get("location")).toBe(`/site/${space.id}/notes/`);
    expect((await get("missing.html")).status).toBe(404);
  });

  test("nothing outside the site folder is served: no .. and no symlinks", async () => {
    const { get, folder } = await makeSite(where);
    writeFileSync(join(folder, "secret.txt"), "secret");
    symlinkSync(join(folder, "secret.txt"), join(folder, "site/link.txt"));
    expect((await get("%2e%2e/secret.txt")).status).toBe(404);
    expect((await get("link.txt")).status).toBe(404);
  });

  test("a space without a site has nothing at its permalink", async () => {
    const { app, store } = await makeSite(where);
    const other = store.create({ name: "Bare" });
    expect((await app.request(`/site/${other.id}/`)).status).toBe(404);
  });

  test("a handler answers with what it returns, and writes in its own space's folder", async () => {
    const { get, handler, folder } = await makeSite(where);
    handler(
      "save",
      `export default async ({ request, files }) => {
        await files.write("data/saved.txt", await request.text());
        return { saved: await files.read("data/saved.txt"), method: request.method };
      };`,
    );
    const res = await get("handlers/save", { method: "POST", body: "hello" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ saved: "hello", method: "POST" });
    expect(readFileSync(join(folder, "data/saved.txt"), "utf8")).toBe("hello");
  });

  test("a handler can't reach outside its space's folder, through its files or Node's own", async () => {
    const { get, handler, dir } = await makeSite(where);
    const outside = join(dir, "outside.txt");
    handler(
      "escape",
      `import { writeFileSync } from "node:fs";
      export default async ({ files }) => {
        const tried = [];
        for (const path of ["../outside.txt", "/etc/passwd"]) await files.write(path, "x").catch((e) => tried.push(e.message));
        try { writeFileSync(${JSON.stringify(outside)}, "x"); } catch (e) { tried.push(e.code); }
        return tried;
      };`,
    );
    const tried = (await (await get("handlers/escape")).json()) as string[];
    expect(tried).toHaveLength(3);
    expect(tried[2]).toBe("ERR_ACCESS_DENIED");
    expect(existsSync(outside)).toBe(false);
  });

  test("a handler's message goes to its space's agent, without waiting for a reply", async () => {
    const { get, handler, sent, space } = await makeSite(where);
    handler("deploy", `export default async ({ agent }) => { await agent.send("Deploy the preview"); };`);
    expect((await get("handlers/deploy", { method: "POST" })).status).toBe(204);
    expect(sent).toEqual([`${space.id}: Deploy the preview`]);
  });

  test("a handler that fails is a 500 with its error; a missing one is a 404", async () => {
    const { get, handler } = await makeSite(where);
    handler("broken", `export default () => { throw new Error("no luck"); };`);
    const res = await get("handlers/broken");
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("no luck");
    expect((await get("handlers/nope")).status).toBe(404);
  });

  test("a handler that sends nonsense on its channel fails its request, not the server", async () => {
    const { get, handler } = await makeSite(where);
    handler(
      "forged",
      `export default () => { process.send({ type: "done", status: 1, headers: [], body: new Uint8Array() }); return new Promise(() => {}); };`,
    );
    handler(
      "odd",
      `export default () => { process.send({ type: "call", id: 0, name: "constructor", args: [] }); return new Promise(() => {}); };`,
    );
    expect((await get("handlers/forged")).status).toBe(500);
    expect((await get("handlers/odd")).status).toBe(500);
  });

  test("a handler can't reach the network, and doesn't get the login", async () => {
    const { get, handler } = await makeSite(where);
    handler(
      "net",
      `export default async ({ request }) => {
        const net = await fetch("http://127.0.0.1:59999/").then(() => "reached", (e) => e.cause?.code ?? String(e.cause ?? e));
        return { net, cookie: request.headers.get("cookie") };
      };`,
    );
    expect(await (await get("handlers/net", { headers: { cookie: "meatspace_session=x" } })).json()).toEqual({
      net: "ERR_ACCESS_DENIED",
      cookie: null,
    });
  });

  test("a handler doesn't run from another site's page", async () => {
    const { get, handler } = await makeSite(where);
    handler("ok", `export default () => "ran";`);
    expect((await get("handlers/ok", { headers: { "sec-fetch-site": "same-site" } })).status).toBe(403);
    expect(await (await get("handlers/ok", { headers: { "sec-fetch-site": "same-origin" } })).json()).toBe("ran");
  });
});

test("the site folder can be pointed elsewhere only once the space has a site", async () => {
  const { store, space, dir } = await makeSite("here");
  const folders = new SpaceFolders(store, options(dir));
  expect(folders.checked(space.id, { settings: { siteFolder: "web" } }).settings?.siteFolder).toBe("web");
  const bare = store.create({ name: "Bare" });
  expect(() => folders.checked(bare.id, { settings: { siteFolder: "web" } })).toThrow("no site yet");
});
