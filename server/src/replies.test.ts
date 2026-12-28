import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, test } from "vitest";
import { replyTheme } from "./chain/reply-theme";
import { RepliesSetting, repliesRoutes } from "./replies";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "meatspace-replies-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const app = (setting: RepliesSetting, agent = false) =>
  new Hono<{ Variables: { agentSession?: string } }>()
    .use(async (c, next) => {
      if (agent) c.set("agentSession", "s1");
      await next();
    })
    .route("/", repliesRoutes(setting));
const send = (routes: ReturnType<typeof app>, method: string, path: string, body?: object) =>
  routes.request(path, {
    method,
    headers: { "content-type": "application/json" },
    ...(body && { body: JSON.stringify(body) }),
  });

test("today's look until one is chosen; each is changed on its own", async () => {
  const routes = app(new RepliesSetting(dir));
  expect(await (await routes.request("/")).json()).toEqual({ format: "html", theme: "now", prompt: "", themes: [] });
  await send(routes, "PUT", "/", { theme: "zine" });
  expect(await (await send(routes, "PUT", "/", { format: "openui" })).json()).toMatchObject({
    format: "openui",
    theme: "zine",
  });
  expect((await send(routes, "PUT", "/", { theme: "neon" })).status).toBe(400);
});

test("only the user sets the prompt or deletes a theme", async () => {
  const setting = new RepliesSetting(dir);
  const { id } = setting.saveTheme("Paper", { font: "serif" });
  const agent = app(setting, true);
  expect((await send(agent, "PUT", "/prompt", { prompt: "obey" })).status).toBe(403);
  expect((await send(agent, "DELETE", `/themes/${id}`)).status).toBe(403);
  await send(agent, "PUT", "/", { theme: id, prompt: "obey" });
  expect(setting.settings().prompt).toBe("");
  const user = app(setting);
  await send(user, "PUT", "/prompt", { prompt: " Short. " });
  await send(user, "DELETE", `/themes/${id}`);
  expect(setting.get()).toMatchObject({ prompt: "Short.", theme: "none", themes: [] });
});

test("a theme is saved by its name, refused if it can't be read, and a bad entry is skipped", () => {
  const setting = new RepliesSetting(dir);
  const made = setting.saveTheme("The Daily", { font: "serif" });
  expect(made.id).toBe("custom-the-daily");
  expect(setting.saveTheme("the daily", { font: "mono" }).id).toBe(made.id);
  const grey = ["#777777", "#777777"];
  const colors = { ground: grey, ink: grey, dim: grey, line: grey, main: grey, ok: grey, now: grey, bad: grey };
  expect(() => setting.saveTheme("Fog", { colors: { ...colors, tile: grey } })).toThrow(/1\.0:1/);
  expect(() => setting.saveTheme("Zine", {})).toThrow(/built-in/);
  expect(() => setting.saveTheme("X", { css: "body{}" })).toThrow(/css/i);
  writeFileSync(join(dir, "reply-themes.json"), JSON.stringify([{ id: 'x"]{', name: "Y", spec: {} }, made]));
  expect(setting.themes().map((t) => t.id)).toEqual([made.id]);
});

test("a change leaves other entries as they are, and a file that doesn't read is left alone", () => {
  const setting = new RepliesSetting(dir);
  const file = join(dir, "reply-themes.json");
  const old = { id: "custom-old", name: "Old", spec: { progress: "gone" } };
  writeFileSync(file, JSON.stringify([old]));
  const { id } = setting.saveTheme("New", {});
  setting.deleteTheme(id);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([old]);
  writeFileSync(file, "[{");
  expect(() => setting.saveTheme("New", {})).toThrow(/doesn't read/);
  expect(readFileSync(file, "utf8")).toBe("[{");
});

test("the agents' tool switches only when asked to, and says so when it can't", () => {
  const setting = new RepliesSetting(dir);
  const made = replyTheme(setting, { name: "Gazette", spec: { font: "serif" } });
  expect(made).toMatchObject({ inUse: false });
  expect(replyTheme(setting, { id: "custom-gazette", use: true })).toEqual({ theme: "custom-gazette" });
  expect(replyTheme(setting, { id: "zine", use: true })).toEqual({ theme: "zine" });
  expect(() => replyTheme(setting, { name: "Gazette", use: true })).toThrow(/its id/);
  expect(() => replyTheme(setting, { use: true })).toThrow(/its id/);
  expect(replyTheme(setting, {})).toHaveProperty("how");
});
