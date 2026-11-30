import { expect, test } from "vitest";
import { makeTestAgents } from "../agents/testing/fake";
import { createApp } from "../app";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { SESSION_COOKIE, SESSION_DAYS } from "./session";
import { makeTestAuth, TEST_PASSWORD } from "./testing";

const app = createApp({ auth: await makeTestAuth(), ...makeTestAgents(), terminals: new FakeTerminalBackend() });
// What a browser adds to the UI's own requests.
const sameOrigin = { "sec-fetch-site": "same-origin" };
const login = (password: string, origin = "http://localhost") =>
  app.request(`${origin}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });

test("API routes need a session", async () => {
  expect((await app.request("/api/health")).status).toBe(401);
  expect((await app.request("/api/nope")).status).toBe(401);
  expect((await app.request("/api/logout", { method: "POST", headers: sameOrigin })).status).toBe(401);
});

test("a wrong password is refused after a delay", async () => {
  const started = Date.now();
  const res = await login("wrong");
  expect(res.status).toBe(401);
  expect(res.headers.get("set-cookie")).toBeNull();
  expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
});

test("attempts during a wrong guess's delay are refused, not queued", async () => {
  const [first, second, third] = await Promise.all([login("wrong 1"), login("wrong 2"), login(TEST_PASSWORD)]);
  expect(first?.status).toBe(401);
  expect(second?.status).toBe(429);
  expect(third?.status).toBe(429);
  expect((await login(TEST_PASSWORD)).status).toBe(204);
});

test("cross-site form posts are refused", async () => {
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "text/plain", origin: "https://evil.example" },
    body: JSON.stringify({ password: TEST_PASSWORD }),
  });
  expect(res.status).toBe(403);
});

test("a body-less POST from another site is refused; one without browser headers isn't", async () => {
  const post = (headers: Record<string, string>) => app.request("/api/logout", { method: "POST", headers });
  expect((await post({ origin: "https://evil.example" })).status).toBe(403);
  expect((await post({ "sec-fetch-site": "same-site" })).status).toBe(403);
  // Past the CSRF check, it's refused for having no session.
  expect((await post({})).status).toBe(401);
});

test("an oversized login body is refused", async () => {
  expect((await login("x".repeat(10_000))).status).toBe(413);
});

test("a malformed login body is a 400", async () => {
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "nope",
  });
  expect(res.status).toBe(400);
});

test("log in, use the API, log out", async () => {
  const res = await login(TEST_PASSWORD);
  expect(res.status).toBe(204);
  const setCookie = res.headers.get("set-cookie") ?? "";
  expect(setCookie).toContain(`Max-Age=${SESSION_DAYS * 24 * 60 * 60}`);
  expect(setCookie).toContain("HttpOnly");
  expect(setCookie).toContain("SameSite=Strict");
  const cookie = setCookie.split(";")[0] ?? "";

  expect((await app.request("/api/health", { headers: { cookie } })).status).toBe(200);

  const out = await app.request("/api/logout", { method: "POST", headers: { ...sameOrigin, cookie } });
  expect(out.status).toBe(204);
  expect(out.headers.get("set-cookie")).toMatch(new RegExp(`^${SESSION_COOKIE}=;.*Max-Age=0`));
});

test("the cookie is Secure over HTTPS", async () => {
  const res = await login(TEST_PASSWORD, "https://meatspace.example");
  expect(res.headers.get("set-cookie")).toContain("Secure");
});
