import { Hono } from "hono";
import { expect, test } from "vitest";
import { requireSession } from "./middleware";
import { sessionCookie } from "./testing";

const secret = "test secret";
const app = new Hono().use(requireSession({ secret })).get("/", (c) => c.text("ok"));
const withCookie = (cookie: string) => app.request("/", { headers: { cookie } });
const signed = (expiresAt: number, key = secret) => sessionCookie(key, expiresAt);
const inAnHour = Date.now() + 60 * 60 * 1000;

test("a missing cookie gets 401", async () => {
  expect((await app.request("/")).status).toBe(401);
});

test("a tampered cookie gets 401", async () => {
  const cookie = await signed(inAnHour);
  expect((await withCookie(cookie.replace(String(inAnHour), String(inAnHour + 1)))).status).toBe(401);
  expect((await withCookie(await signed(inAnHour, "other secret"))).status).toBe(401);
});

test("an expired cookie gets 401", async () => {
  expect((await withCookie(await signed(Date.now() - 1000))).status).toBe(401);
});

test("a valid cookie passes", async () => {
  const res = await withCookie(await signed(inAnHour));
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("ok");
});
