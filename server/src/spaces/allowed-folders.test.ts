import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FolderListing } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { listFolders } from "../agents/folder-list";
import { resolveWorkingFolder } from "../agents/registry";
import { AllowedFolders } from "./allowed-folders";
import { allowedFoldersRoutes } from "./routes";

const listLocal = (roots: string[], path?: string) => listFolders(["sh", "-c"], roots, path);
const realHome = process.env.HOME;
afterEach(() => {
  process.env.HOME = realHome;
});

const tmp = () => mkdtempSync(join(tmpdir(), "meatspace-allowed-"));

function make() {
  const config = tmp();
  const projects = tmp();
  let extra: string[] = [];
  const allowed: AllowedFolders = new AllowedFolders(config, () => (extra = allowed.get()), listLocal);
  const routes = allowedFoldersRoutes(allowed);
  const put = (folders: string[], headers: Record<string, string> = {}) =>
    routes.request("/", {
      method: "PUT",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ folders }),
    });
  return { config, projects, routes, put, resolve: (p: string) => resolveWorkingFolder(p, [projects, ...extra]) };
}

test("a listed folder becomes allowed at once and stops being allowed once removed", async () => {
  const { config, put, resolve, routes } = make();
  const other = tmp();
  expect(() => resolve(other)).toThrow(/not under an allowed folder/);
  const res = await put([other]);
  expect(res.status).toBe(200);
  expect(await (await routes.request("/")).json()).toEqual({ folders: [other] });
  expect(JSON.parse(readFileSync(join(config, "settings.json"), "utf8")).allowedFolders).toEqual([other]);
  expect(resolve(other)).toBe(other);
  await put([]);
  expect(() => resolve(other)).toThrow();
});

test("only existing absolute folders are accepted", async () => {
  const { put, config } = make();
  const file = join(tmp(), "f");
  writeFileSync(file, "x");
  expect((await put([join(tmp(), "missing")])).status).toBe(400);
  expect((await put([file])).status).toBe(400);
  expect((await put(["relative/dir"])).status).toBe(400);
  expect(() => readFileSync(join(config, "settings.json"))).toThrow();
  const dir = join(tmp(), "d");
  mkdirSync(dir);
  expect((await put([dir, dir])).status).toBe(200);
});

test("agents' tokens are refused", async () => {
  const { allowed } = { allowed: new AllowedFolders(tmp(), () => {}, listLocal) };
  const { Hono } = await import("hono");
  const app = new Hono()
    .use(async (c, next) => {
      c.set("agentSession", "s1");
      await next();
    })
    .route("/", allowedFoldersRoutes(allowed));
  const res = await app.request("/", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ folders: [tmp()] }),
  });
  expect(res.status).toBe(403);
  expect(allowed.get()).toEqual([]);
});

test("a typed ~ path is expanded, and a missing or relative one gets a clear error", async () => {
  const { put } = make();
  const home = tmp();
  mkdirSync(join(home, "code"));
  process.env.HOME = home;
  const ok = await put(["~/code"]);
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ folders: [join(realpathSync(home), "code")] });
  const missing = await put(["~/nope"]);
  expect(missing.status).toBe(400);
  expect(((await missing.json()) as { error: string }).error).toContain("not an existing folder");
  expect(((await (await put(["relative/dir"])).json()) as { error: string }).error).toContain("not an absolute path");
});

test("the picker lists from the home folder outside the allowed ones, for users only", async () => {
  const { routes } = make();
  const home = tmp();
  mkdirSync(join(home, "Desktop/services-directory"), { recursive: true });
  process.env.HOME = home;
  const top = (await (await routes.request(`/browse?path=${encodeURIComponent(home)}`)).json()) as FolderListing;
  expect(top.folders).toEqual([join(home, "Desktop")]);
  const nested = (await (await routes.request("/browse?path=~/Desktop")).json()) as FolderListing;
  expect(nested.folders).toEqual([join(home, "Desktop/services-directory")]);
  expect((await routes.request(`/browse?path=${encodeURIComponent(tmp())}`)).status).toBe(400);
  expect((await routes.request("/browse")).status).toBe(200);

  const { Hono } = await import("hono");
  const agentApp = new Hono()
    .use(async (c, next) => {
      c.set("agentSession", "s1");
      await next();
    })
    .route("/", routes);
  expect((await agentApp.request(`/browse?path=${encodeURIComponent(home)}`)).status).toBe(403);
});
