import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { expect, test } from "vitest";
import { framedOnlyBy, MayEmbed, mayEmbedRoutes } from "./embedding";

function make(agent = false) {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-embed-"));
  const setting = new MayEmbed(dir);
  const app = new Hono()
    .use(framedOnlyBy(() => setting.now()))
    .use(async (c, next) => {
      if (agent) c.set("agentSession", "s1");
      await next();
    })
    .get("/page", (c) => c.html("hi"))
    .get("/own", (c) => c.html("hi", 200, { "content-security-policy": "sandbox" }))
    .route("/setting", mayEmbedRoutes(setting));
  const change = (body: object) =>
    app.request("/setting", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const put = (origins: string[]) => change({ origins });
  const policy = async (path = "/page") => (await app.request(path)).headers.get("content-security-policy");
  return { app, change, put, policy, dir };
}

test("nothing but Meatspace itself may frame it, and what's listed may from then on", async () => {
  const { put, policy } = make();
  expect(await policy()).toBe("frame-ancestors 'self'");
  expect((await put(["https://notes.example.com/"])).status).toBe(200);
  expect(await policy()).toBe("frame-ancestors 'self' https://notes.example.com");
  await put([]);
  expect(await policy()).toBe("frame-ancestors 'self'");
});

test("while anyone may, no answer says who can frame it, and the list is kept", async () => {
  const { app, change, put, policy } = make();
  await put(["https://notes.example.com"]);
  expect((await change({ anyone: true })).status).toBe(200);
  expect(await policy()).toBeNull();
  expect((await app.request("/page")).headers.get("x-frame-options")).toBeNull();
  expect(await policy("/own")).toBe("sandbox");
  await change({ anyone: false });
  expect(await policy()).toBe("frame-ancestors 'self' https://notes.example.com");
});

test("a page's own policy stays, beside it", async () => {
  expect(await make().policy("/own")).toBe("sandbox, frame-ancestors 'self'");
});

test("only whole https addresses are taken", async () => {
  const { put, policy } = make();
  for (const bad of [
    "http://notes.example.com",
    "https://*.example.com",
    "*",
    "https:",
    "https://notes.example.com/page",
    "https://me@notes.example.com",
    "https://a.example.com https://b.example.com",
    "https://a.example.com; script-src *",
  ])
    expect((await put([bad])).status, bad).toBe(400);
  expect(await policy()).toBe("frame-ancestors 'self'");
});

test("an agent can read the list, not change it", async () => {
  const { app, change, put, policy } = make(true);
  expect((await app.request("/setting")).status).toBe(200);
  expect((await put(["https://notes.example.com"])).status).toBe(403);
  expect((await change({ anyone: true })).status).toBe(403);
  expect(await policy()).toBe("frame-ancestors 'self'");
});

test("settings.json that can't be read lets nothing else in, and Meatspace goes on", async () => {
  const { app, put, policy, dir } = make();
  await put(["https://notes.example.com"]);
  writeFileSync(join(dir, "settings.json"), "{");
  expect(await policy()).toBe("frame-ancestors 'self'");
  expect((await app.request("/page")).status).toBe(200);
});
