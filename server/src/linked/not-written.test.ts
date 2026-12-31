import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, expect, test } from "vitest";
import { type Around, Sites } from "../site/sites";
import { docRoutes } from "../spaces/doc-routes";
import { SpaceFolders } from "../spaces/folders";
import { SpaceStore } from "../spaces/store";
import { Wiki } from "../spaces/wiki";
import { handlerMayWrite, linkMayChange, linkMayFor } from "./not-written";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp() {
  const dir = mkdtempSync(join(tmpdir(), "not-written-"));
  dirs.push(dir);
  return dir;
}

/** A space with its Site in `web/public`, one in its folder with its Site in `pages`, and one with none yet. */
async function there() {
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
  const space = (name: string, path: string) => {
    mkdirSync(path, { recursive: true });
    return store.create({ name, settings: { folder: { kind: "existing", path } } });
  };
  const outer = space("Outer", at);
  const inner = space("Inner", join(at, "projects/inner"));
  space("None", join(at, "none"));
  await sites.create(outer.id, "web/public");
  await sites.create(inner.id, "pages");
  const change = (method: string, path: string, body?: object, of: string = outer.id) => {
    const [route = "", ...rest] = path.split("/");
    const params: Record<string, string> = rest.length ? { space: of, name: rest.join("/") } : { space: of };
    return linkMayChange(sites.around(of), of, method, `/api/spaces/${of}/${route}/${rest.join("/")}`, params, body);
  };
  return { at, change, outer, inner, sites, store, folders };
}

test("nothing in a Site's folder is written, moved or deleted over a link", async () => {
  const { change, inner } = await there();
  const refused = [
    change("PUT", "text/web/public/index.html", { text: "" }),
    change("PUT", "text/web/public/new/page.html", { text: "" }),
    change("PUT", "text/WEB/Public/index.html", { text: "" }),
    change("PUT", "docs/web/public/notes", { text: "" }),
    change("PUT", "docs/%20web/public/notes", { text: "" }),
    change("DELETE", "docs/web/public/notes"),
    change("DELETE", "doc-folders/web/public"),
    change("POST", "doc-folders", { name: "web/public/more" }),
    change("POST", "move-doc", { from: "notes", to: "web/public/notes" }),
    change("POST", "move-doc", { from: "web/public/notes", to: "notes" }),
    change("POST", "move-doc-folder", { from: "drafts", to: "web/public/drafts" }),
    change("POST", "move-doc-folder", { from: "web/public", to: "drafts" }),
    // The Site of the space inside this one, not called `site`, asked as this one.
    change("PUT", "text/projects/inner/pages/index.html", { text: "" }),
    change("PUT", "text/pages/index.html", { text: "" }, inner.id),
    // Where a Site would be taken from, in a space with none yet.
    change("PUT", "text/none/site/index.html", { text: "" }),
    change("POST", "move-doc-folder", { from: "drafts", to: "none/site" }),
  ];
  for (const [i, asked] of refused.entries()) await expect(asked, String(i)).rejects.toThrow("Site's folder");
});

test("a folder that holds a Site is neither moved nor deleted over a link", async () => {
  const { change } = await there();
  for (const asked of [
    change("DELETE", "doc-folders/web"),
    change("POST", "move-doc-folder", { from: "web", to: "old" }),
    change("POST", "move-doc-folder", { from: "projects", to: "old" }),
    change("POST", "move-doc-folder", { from: "drafts", to: "web" }),
  ])
    await expect(asked).rejects.toThrow("Site's folder");
});

test("a symlink into a Site's folder isn't written through, and the rest of the space is written as before", async () => {
  const { at, change } = await there();
  symlinkSync(join(at, "web/public/index.html"), join(at, "readme.md"));
  symlinkSync(join(at, "web/public/index.html"), join(at, "page.txt"));
  for (const asked of [change("PUT", "docs/readme", { text: "" }), change("PUT", "text/page.txt", { text: "" })])
    await expect(asked).rejects.toThrow("Site's folder");
  writeFileSync(join(at, "web/notes.md"), "");
  await change("PUT", "docs/web", { text: "" });
  await change("PUT", "docs/web/notes", { text: "" });
  await change("PUT", "text/web/publicity.txt", { text: "" });
  await change("POST", "move-doc", { from: "web/notes", to: "notes" });
  await change("POST", "doc-folders", { name: "drafts" });
  await change("DELETE", "doc-folders/none");
});

test("on another machine, where a symlink can't be followed, a file isn't written through one", async () => {
  const around: Around = {
    root: "/home/x/space",
    local: false,
    sites: [{ space: "s", root: "/home/x/space", folder: "site", set: true }],
    there: () => true,
    kind: async (path) => (path === "readme.md" ? "other" : "file"),
    runs: async () => [],
  };
  const write = (name: string) =>
    linkMayChange(around, "s", "PUT", `/api/spaces/s/docs/${name}`, { space: "s", name }, { text: "" });
  await expect(write("readme")).rejects.toThrow("symlink");
  await expect(write("site/x")).rejects.toThrow("Site's folder");
  await write("notes");
});

test("nothing is moved to where it would bring a Site with it, though there's none there yet", async () => {
  const { at, change } = await there();
  // None has no Site: its folder, and what holds its `site`, aren't to be put in place from elsewhere.
  for (const to of ["none", "none/site"])
    await expect(change("POST", "move-doc-folder", { from: "tmp", to })).rejects.toThrow("Site's folder");
  // With the space's own folder moved aside, it's still where its Site would be.
  renameSync(join(at, "none"), join(at, "aside"));
  for (const to of ["none", "none/site"])
    await expect(change("POST", "move-doc-folder", { from: "tmp", to })).rejects.toThrow("Site's folder");
  await expect(change("PUT", "text/none/site/index.html", { text: "" })).rejects.toThrow("Site's folder");
  await change("POST", "move-doc-folder", { from: "tmp", to: "elsewhere" });
});

test("what a Site's command names isn't written, moved or deleted over a link", async () => {
  const { at, change, sites, outer } = await there();
  const run = { build: { run: ["./scripts/build.sh"] }, x: { run: ["node", "tools/x.js", "--fast"] } };
  writeFileSync(join(at, "web/public/commands.json"), JSON.stringify(run));
  mkdirSync(join(at, "real"));
  writeFileSync(join(at, "real/x.js"), "");
  symlinkSync(join(at, "real"), join(at, "tools"));
  for (const asked of [
    change("PUT", "text/scripts/build.sh", { text: "" }),
    change("PUT", "text/real/x.js", { text: "" }),
    change("POST", "move-doc-folder", { from: "scripts", to: "old" }),
    change("POST", "move-doc-folder", { from: "tmp", to: "scripts" }),
    change("DELETE", "doc-folders/scripts"),
    change("DELETE", "doc-folders/real"),
  ])
    await expect(asked).rejects.toThrow("command runs that");
  for (const path of ["scripts/build.sh", "real/x.js", "tools/x.js"])
    await expect(handlerMayWrite(sites.around(outer.id), outer.id, path), path).rejects.toThrow("command runs that");
  await change("PUT", "text/scripts/other.sh", { text: "" });
  await handlerMayWrite(sites.around(outer.id), outer.id, "scripts/data.json");
});

test("a move over a link rewrites no links in Site folders or in spaces it isn't shown", async () => {
  const { at, sites, store, folders, outer } = await there();
  const hidden = temp();
  const other = store.create({ name: "Hidden", settings: { folder: { kind: "existing", path: hidden } } });
  writeFileSync(join(at, "other.md"), "");
  const linking = [join(at, "notes.md"), join(at, "web/public/links.md"), join(hidden, "far.md")];
  writeFileSync(linking[0] as string, "[[other]]");
  writeFileSync(linking[1] as string, "[[other]]");
  writeFileSync(linking[2] as string, "[[Outer:other]]");
  const links = { get: () => ({}) as never, shows: (_: unknown, space: string) => space !== other.id };
  const app = new Hono<{ Variables: { linkUser: string } }>()
    .use(async (c, next) => {
      c.set("linkUser", "l1");
      await next();
    })
    .route("/", docRoutes(folders, new Wiki(store, folders), linkMayFor(links, sites)));
  const moved = await app.request(`/${outer.id}/move-doc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ from: "other", to: "renamed" }),
  });
  expect(moved.status).toBe(204);
  expect(linking.map((file) => readFileSync(file, "utf8"))).toEqual(["[[renamed]]", "[[other]]", "[[Outer:other]]"]);
});
