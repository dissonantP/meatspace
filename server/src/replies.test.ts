import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { RepliesSetting, repliesRoutes } from "./replies";

const dir = mkdtempSync(join(tmpdir(), "meatspace-replies-"));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("today's look until one is chosen; each is changed on its own", async () => {
  const routes = repliesRoutes(new RepliesSetting(dir));
  const put = (body: object) =>
    routes.request("/", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(await (await routes.request("/")).json()).toEqual({ format: "html", theme: "now" });
  await put({ theme: "zine" });
  expect(await (await put({ format: "openui" })).json()).toEqual({ format: "openui", theme: "zine" });
  expect((await put({ theme: "neon" })).ok).toBe(false);
});
