import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HealthResponse } from "@meatspace/shared";
import { expect, test } from "vitest";
import { makeTestAgents } from "./agents/testing/fake";
import { createApp } from "./app";
import { makeTestAuth, sessionCookie } from "./auth/testing";
import { FakeTerminalBackend } from "./terminals/testing/fake";

const webDist = mkdtempSync(join(tmpdir(), "meatspace-web-"));
writeFileSync(join(webDist, "index.html"), "<h1>meatspace</h1>");
const auth = await makeTestAuth();
const app = createApp({ auth, ...makeTestAgents(), webDist, terminals: new FakeTerminalBackend() });
const headers = { cookie: await sessionCookie(auth.secret, Date.now() + 60_000) };

test("GET /api/health matches the shared schema", async () => {
  const res = await app.request("/api/health", { headers });
  expect(res.status).toBe(200);
  const health = HealthResponse.parse(await res.json());
  expect(health.status).toBe("ok");
  expect(health.bootId).toBeTruthy();
});

test("unknown /api paths are 404", async () => {
  const res = await app.request("/api/nope", { headers });
  expect(res.status).toBe(404);
});

test("other paths fall back to the UI's index.html, without a session", async () => {
  const res = await app.request("/some/page");
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("meatspace");
});

test("a site's page without a session shows the login page, as a 401", async () => {
  const res = await app.request("/site/some-space/index.html");
  expect(res.status).toBe(401);
  expect(await res.text()).toContain("meatspace");
});
