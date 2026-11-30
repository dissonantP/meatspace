import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PASSWORD_TOO_SHORT } from "@meatspace/shared";
import { expect, test } from "vitest";
import { makeTestAgents } from "../agents/testing/fake";
import { createApp } from "../app";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { Auth } from "./store";
import { makeTestAuth, TEST_PASSWORD } from "./testing";

const sameOrigin = { "sec-fetch-site": "same-origin", "content-type": "application/json" };
const appWith = (
  auth: Auth,
  opts: { setupToken?: string; cliReady?: () => Promise<boolean>; onLogout?: () => void } = {},
) => createApp({ auth, ...makeTestAgents(), terminals: new FakeTerminalBackend(), ...opts });
type App = ReturnType<typeof appWith>;
const post = (app: App, path: string, body?: unknown, cookie = "") =>
  app.request(path, { method: "POST", headers: { ...sameOrigin, cookie }, body: JSON.stringify(body ?? {}) });
const cookieOf = (res: Response) => res.headers.get("set-cookie")?.split(";")[0] ?? "";
const health = (app: App, cookie: string) => app.request("/api/health", { headers: { cookie } });

test("changing the password: a wrong current one is refused, then the new one replaces it and logs other browsers out", async () => {
  let loggedOut = 0;
  const app = appWith(await makeTestAuth(), { onLogout: () => loggedOut++ });
  const other = cookieOf(await post(app, "/api/login", { password: TEST_PASSWORD }));
  const mine = cookieOf(await post(app, "/api/login", { password: TEST_PASSWORD }));

  const wrong = await post(app, "/api/account/password", { current: "nope", password: "new password" }, mine);
  expect(wrong.status).toBe(403);
  expect((await health(app, mine)).status).toBe(200);

  const changed = await post(app, "/api/account/password", { current: TEST_PASSWORD, password: "new password" }, mine);
  expect(changed.status).toBe(204);
  expect(loggedOut).toBe(1);
  expect((await health(app, other)).status).toBe(401);
  expect((await health(app, mine)).status).toBe(401);
  expect((await health(app, cookieOf(changed))).status).toBe(200);
  expect((await post(app, "/api/login", { password: TEST_PASSWORD })).status).toBe(401);
  expect((await post(app, "/api/login", { password: "new password" })).status).toBe(204);
});

test("changing the password needs a session and a new password", async () => {
  const app = appWith(await makeTestAuth());
  expect((await post(app, "/api/account/password", { current: TEST_PASSWORD, password: "x" })).status).toBe(401);
  const cookie = cookieOf(await post(app, "/api/login", { password: TEST_PASSWORD }));
  expect((await post(app, "/api/account/password", { current: TEST_PASSWORD, password: "" }, cookie)).status).toBe(400);
});

test("a new password needs 8 characters, counted as characters, not UTF-16 units; a short one isn't saved", async () => {
  const app = appWith(await makeTestAuth());
  const cookie = cookieOf(await post(app, "/api/login", { password: TEST_PASSWORD }));
  const short = await post(app, "/api/account/password", { current: TEST_PASSWORD, password: "1234567" }, cookie);
  expect(short.status).toBe(400);
  expect(await short.json()).toEqual({ error: PASSWORD_TOO_SHORT });
  // Four emoji are eight UTF-16 units but four characters.
  expect(
    (await post(app, "/api/account/password", { current: TEST_PASSWORD, password: "🥩🥩🥩🥩" }, cookie)).status,
  ).toBe(400);
  expect((await post(app, "/api/login", { password: TEST_PASSWORD })).status).toBe(204);
  expect(
    (await post(app, "/api/account/password", { current: TEST_PASSWORD, password: "12345678" }, cookie)).status,
  ).toBe(204);
});

test("first run refuses a short password without using up the setup link", async () => {
  const app = appWith(new Auth(mkdtempSync(join(tmpdir(), "meatspace-config-"))), { setupToken: "the-token" });
  const short = await post(app, "/api/setup/password", { token: "the-token", password: "short" });
  expect(short.status).toBe(400);
  expect(await short.json()).toEqual({ error: PASSWORD_TOO_SHORT });
  expect((await post(app, "/api/setup/password", { token: "the-token", password: "long enough" })).status).toBe(204);
});

test("first run: only the setup link's token sets the password, once; Start needs a ready agent CLI", async () => {
  let ready = false;
  const app = appWith(new Auth(mkdtempSync(join(tmpdir(), "meatspace-config-"))), {
    setupToken: "the-token",
    cliReady: async () => ready,
  });
  const status = async () => (await app.request("/api/setup")).json();
  expect(await status()).toEqual({ firstRun: true, passwordSet: false });
  expect((await post(app, "/api/login", { password: "" })).status).toBe(401);

  expect((await post(app, "/api/setup/password", { token: "wrong", password: "first password" })).status).toBe(403);
  const set = await post(app, "/api/setup/password", { token: "the-token", password: "first password" });
  expect(set.status).toBe(204);
  const cookie = cookieOf(set);
  expect((await health(app, cookie)).status).toBe(200);
  expect((await post(app, "/api/setup/password", { token: "the-token", password: "other password" })).status).toBe(409);
  expect(await status()).toEqual({ firstRun: true, passwordSet: true });

  expect((await post(app, "/api/setup/finish", {})).status).toBe(401);
  expect((await post(app, "/api/setup/finish", {}, cookie)).status).toBe(409);
  ready = true;
  expect((await post(app, "/api/setup/finish", {}, cookie)).status).toBe(204);
  expect(await status()).toEqual({ firstRun: false, passwordSet: true });
  expect((await post(app, "/api/setup/finish", {}, cookie)).status).toBe(409);
});

test("with a password already set, no setup token works", async () => {
  const app = appWith(await makeTestAuth(), { setupToken: "the-token" });
  expect((await post(app, "/api/setup/password", { token: "the-token", password: "first password" })).status).toBe(409);
});
