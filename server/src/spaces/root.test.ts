import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { resolveWorkingFolder } from "../agents/registry";
import { writeDoc } from "./docs";
import { SpaceFolders } from "./folders";
import { SpacesRoot } from "./root";
import { spacesRootRoutes } from "./routes";
import { SpaceStore } from "./store";

const tmp = () => mkdtempSync(join(tmpdir(), "meatspace-root-"));

/** Spaces with their root in `config`, and folders on this machine allowed under `projects` and the spaces roots. */
function makeRoot() {
  const config = tmp();
  const projects = tmp();
  const spaces = new SpaceStore(config, () => ({}));
  let roots: string[] = [];
  const resolveFolder = (path: string) => resolveWorkingFolder(path, [projects, ...roots]);
  const root = new SpacesRoot(config, spaces, { resolveFolder, onChange: (r) => (roots = r) });
  roots = root.all();
  const folders = new SpaceFolders(spaces, {
    attachments: "/tmp/meatspace-test-attachments",
    root: () => root.get(),
    resolveFolder,
    checkHost: () => {},
    remote: () => {
      throw new Error("no other hosts");
    },
  });
  const routes = spacesRootRoutes(root);
  const put = (path: string) =>
    routes.request("/", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path }),
    });
  const autoSpace = (name: string) => {
    const space = spaces.create({ name, parentId: "home" });
    const folder = folders.ensure(space.id);
    writeDoc(folder, "notes", "hi");
    return folder;
  };
  return { config, projects, root, routes, put, autoSpace, roots: () => roots };
}

test("the QA flow: a new spaces folder gets the Auto folders made afterwards; earlier ones stay where they are", async () => {
  const { config, projects, routes, put, autoSpace, roots } = makeRoot();
  expect(await (await routes.request("/")).json()).toEqual({ path: join(config, "spaces") });
  const before = autoSpace("Before");
  expect(dirname(before)).toBe(join(config, "spaces"));

  const moved = join(projects, "spaces");
  mkdirSync(moved);
  const res = await put(moved);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ path: moved });
  expect(JSON.parse(readFileSync(join(config, "settings.json"), "utf8")).spacesRoot).toBe(moved);

  const after = autoSpace("After");
  expect(dirname(after)).toBe(moved);
  expect(readFileSync(join(after, "notes.md"), "utf8")).toBe("hi");
  expect(readFileSync(join(before, "notes.md"), "utf8")).toBe("hi");
  // Agents here can still work in the folder made before.
  expect(roots()).toEqual([moved, join(config, "spaces")]);
});

test("the spaces folder must be a folder agents here may already work in", async () => {
  const { put } = makeRoot();
  expect((await put("/etc")).status).toBe(400);
  expect((await put("/nowhere/at/all")).status).toBe(400);
  expect((await put("relative")).status).toBe(400);
});

test("agents' tokens can't move the spaces folder", async () => {
  const { root, config } = makeRoot();
  const { Hono } = await import("hono");
  const app = new Hono()
    .use(async (c, next) => {
      c.set("agentSession", "s1");
      await next();
    })
    .route("/", spacesRootRoutes(root));
  const res = await app.request("/", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: tmp() }),
  });
  expect(res.status).toBe(403);
  expect(root.get()).toBe(join(config, "spaces"));
});
