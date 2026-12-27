import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ClaudeAccounts } from "../claude-accounts/accounts";
import { claudePaths } from "../claude-accounts/paths";
import { claudeAccountRoutes } from "../claude-accounts/routes";
import { claudeLoginRoutes } from "../client/claude-login";
import { saveClientConfig } from "../client/config";
import { run } from "../client/run";
import { listen } from "../client/socket";
import { loadSettings } from "../settings";
import { AccountShare } from "./account-share";
import { hearHost, PROTOCOL, sayClient } from "./hello";
import { answer } from "./link";
import { Machines } from "./machines";
import { fakeBox } from "./testing/box";

vi.setConfig({ testTimeout: 30_000 });
const waitFor = <T>(check: () => T) => vi.waitFor(check, { timeout: 12_000, interval: 20 });
const made: string[] = [];
const cleanups: (() => unknown)[] = [];
// Made-up logins in throwaway folders: the real ones are never looked at.
beforeEach(() => vi.stubEnv("CLAUDE_CONFIG_DIR", temp()));
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function temp() {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "share-"));
  made.push(dir);
  return dir;
}

function logIn(dir: string, who: string, expiresAt = Date.now() + 3600_000) {
  const ids = { accountUuid: `uuid-${who}`, organizationUuid: `org-${who}` };
  const tokens = {
    accessToken: `access-${who}`,
    refreshToken: `refresh-${who}`,
    expiresAt,
    scopes: ["user:inference"],
    subscriptionType: "max",
  };
  writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: tokens }));
  writeFileSync(
    join(dir, ".claude.json"),
    JSON.stringify({ oauthAccount: { ...ids, emailAddress: `${who}@example.com` } }),
  );
}
const tokenIn = (dir: string) =>
  JSON.parse(readFileSync(join(dir, ".credentials.json"), "utf8")).claudeAiOauth?.accessToken;

/** A server logged in to `one`, with the machines it's given in its settings. */
function server() {
  const [claudeDir, configDir] = [temp(), temp()];
  logIn(claudeDir, "one");
  const machines = new Machines(configDir);
  const changed: string[] = [];
  const wentOn: string[] = [];
  const waiting = new Set<string>();
  const renew = vi.fn(async () => logIn(claudeDir, "renewed"));
  const share = new AccountShare({
    machines,
    configDir,
    accounts: () => new ClaudeAccounts(claudePaths({}, "/nowhere", claudeDir), "linux"),
    renew,
    onChange: (name) => changed.push(name),
    waits: (name) => waiting.has(name),
    goOn: (name) => wentOn.push(name),
  });
  cleanups.push(async () => {
    share.close();
    await machines.close();
  });
  const add = (boxes: Record<string, { prefix: string[] }>) => {
    const hosts = Object.fromEntries(Object.entries(boxes).map(([n, { prefix }]) => [n, { client: true, prefix }]));
    writeFileSync(join(configDir, "settings.json"), JSON.stringify({ hosts }));
    for (const [name, { prefix }] of Object.entries(boxes)) machines.set(name, prefix);
  };
  return { claudeDir, configDir, machines, share, add, changed, wentOn, waiting, renew };
}

/** A machine whose client answers `did` to every login, keeping what it was sent. */
async function machine(
  says: { claudeAccounts?: boolean; borrowsClaude?: boolean; platform?: string },
  did = "switched",
) {
  const m = { sent: [] as (string | undefined)[], did };
  const app = new Hono()
    .get("/status", (c) => c.json({ platform: "linux", folders: ["/w"], terminals: false, ...says }))
    .put("/claude-login", async (c) => {
      const text = await c.req.text();
      expect(text).not.toContain("refresh-");
      m.sent.push(JSON.parse(text).tokens.accessToken);
      return c.json({ did: m.did });
    })
    .delete("/claude-login", (c) => {
      m.sent.push(undefined);
      return c.json({ did: "gave-back" });
    });
  const b = fakeBox();
  cleanups.push(
    await listen(b.dir, async (socket) => {
      socket.on("error", () => undefined);
      sayClient(socket, { protocol: PROTOCOL });
      if (!(await hearHost(socket, 10_000).catch(() => undefined))) return socket.destroy();
      await answer(socket, app.fetch as never);
    }),
  );
  return Object.assign(m, b);
}

test("every machine that lets it gets the login; the others say why not", async () => {
  const s = server();
  const [a, off, old, mac] = await Promise.all([
    machine({ claudeAccounts: true }),
    machine({ claudeAccounts: false }),
    machine({}),
    machine({ claudeAccounts: true, platform: "darwin 24.1.0 arm64" }),
  ]);
  s.add({ a, off, old, mac, gone: { prefix: ["false"] } });
  await waitFor(() => {
    expect(s.machines.list().filter((m) => m.connected)).toHaveLength(4);
    expect(a.sent).toEqual(["access-one"]);
    expect(s.share.borrows("a")).toBe(true);
  });
  expect(await s.share.list()).toEqual({
    machines: [
      { name: "a", own: false, shared: true },
      { name: "gone", own: false, shared: false, why: "offline" },
      { name: "mac", own: false, shared: false, why: "unsupported" },
      { name: "off", own: false, shared: false, why: "off" },
      { name: "old", own: false, shared: false, why: "update" },
    ],
  });
  expect(s.changed).toEqual(["a"]);
  expect([off.sent, old.sent, mac.sent]).toEqual([[], [], []]);

  // Logged out here for a moment: it isn't logged out there.
  rmSync(join(s.claudeDir, ".credentials.json"));
  await s.share.all();
  expect(a.sent).toEqual(["access-one"]);
  expect((await s.share.list()).notGiven).toBe("logged-out");

  a.did = "busy";
  logIn(s.claudeDir, "two");
  await s.share.switched();
  expect(a.sent.at(-1)).toBe("access-two");
  expect((await s.share.list()).machines[0]).toEqual({ name: "a", own: false, shared: false, why: "busy" });
  // It still has the one before.
  expect(s.share.borrows("a")).toBe(true);
  expect(s.renew).not.toHaveBeenCalled();
});

test("one that has the login keeps it while it can't be read here, also after a restart", async () => {
  const s = server();
  writeFileSync(join(s.claudeDir, ".credentials.json"), "{ half");
  const a = await machine({ claudeAccounts: true, borrowsClaude: true });
  s.add({ a });
  await waitFor(() => expect(s.share.borrows("a")).toBe(true));
  await s.share.switched();
  expect(await s.share.list()).toEqual({ machines: [{ name: "a", own: false, shared: false }] });
  expect(a.sent).toEqual([]);
});

test("one that's kept out goes back to its own, and stays there", async () => {
  const s = server();
  const a = await machine({ claudeAccounts: true });
  s.add({ a });
  await waitFor(() => expect(s.share.borrows("a")).toBe(true));
  await s.share.keepOwn("a", true);
  expect(loadSettings(s.configDir).hosts.a).toMatchObject({ client: true, ownClaudeAccount: true });
  await s.share.all();
  expect(a.sent).toEqual(["access-one", undefined, undefined]);
  expect(s.share.borrows("a")).toBe(false);
  expect(await s.share.list()).toEqual({ machines: [{ name: "a", own: true, shared: false }] });
  await s.share.keepOwn("a", false);
  expect(a.sent.at(-1)).toBe("access-one");
});

test("a login that ran out is renewed here before it's sent", async () => {
  const s = server();
  const a = await machine({ claudeAccounts: true });
  s.add({ a });
  await waitFor(() => expect(s.share.borrows("a")).toBe(true));
  logIn(s.claudeDir, "stale", Date.now() - 1);
  await s.share.all();
  expect(a.sent).toEqual(["access-one"]);
  await s.share.switched();
  expect(a.sent).toEqual(["access-one", "access-renewed"]);
});

test("turns that wait for a login run again once for each", async () => {
  const s = server();
  const a = await machine({ claudeAccounts: true });
  s.add({ a });
  await waitFor(() => expect(s.share.borrows("a")).toBe(true));
  expect(s.wentOn).toEqual([]);
  // It failed with the login before this one.
  s.waiting.add("a");
  s.share.loginFailed("a");
  expect(s.wentOn).toEqual(["a"]);
  s.share.loginFailed("a");
  await s.share.all();
  expect(s.wentOn).toEqual(["a"]);
  logIn(s.claudeDir, "two");
  await s.share.all();
  expect(s.wentOn).toEqual(["a", "a"]);
});

test("the real client is on the login while its owner lets it, and on its own again after", async () => {
  const there = temp();
  vi.stubEnv("CLAUDE_CONFIG_DIR", there);
  logIn(there, "own");
  const s = server();
  const b = fakeBox();
  const config = { folders: ["/"], terminals: false, claudeAccounts: true };
  saveClientConfig(b.dir, config);
  const stop = new AbortController();
  const running = run(b.dir, { log: () => undefined, signal: stop.signal });
  cleanups.push(async () => {
    stop.abort();
    await running;
  });
  s.add({ box: b });
  await waitFor(() => expect(tokenIn(there)).toBe("access-one"));
  expect(readFileSync(join(there, ".credentials.json"), "utf8")).not.toContain("refresh");
  saveClientConfig(b.dir, { ...config, claudeAccounts: false });
  await waitFor(() => expect(tokenIn(there)).toBe("access-own"));
  await s.share.all();
  expect(tokenIn(there)).toBe("access-own");

  saveClientConfig(b.dir, config);
  await waitFor(() => expect(tokenIn(there)).toBe("access-one"));
  // Removed in Admin.
  s.machines.set("box");
  await waitFor(() => expect(tokenIn(there)).toBe("access-own"));
});

test("a client answers a bad login in a word, and takes them in the order they came", async () => {
  const there = temp();
  vi.stubEnv("CLAUDE_CONFIG_DIR", there);
  logIn(there, "own");
  const dir = temp();
  mkdirSync(dir, { recursive: true });
  const app = claudeLoginRoutes(dir, () => undefined);
  const put = async (body: string) => (await app.request("/", { method: "PUT", body })).json();
  const login = (accessToken: string) =>
    JSON.stringify({
      tokens: { accessToken, expiresAt: Date.now() + 1000, scopes: [], subscriptionType: "max", refreshToken: "r" },
      account: { accountUuid: "u", organizationUuid: "o", emailAddress: "x@example.com" },
    });
  expect(await put(login("access-x"))).toEqual({ did: "off" });
  saveClientConfig(dir, { folders: ["/"], terminals: false, claudeAccounts: true });
  const said = vi.spyOn(console, "error");
  for (const bad of ['{"tokens": secret-text', "{}", login("two\nlines"), " ".repeat(70_000)])
    expect(await put(bad)).toEqual({ did: "failed" });
  expect(said).not.toHaveBeenCalled();
  const [first, then] = await Promise.all([put(login("access-x")), app.request("/", { method: "DELETE" })]);
  expect([first, await then.json()]).toEqual([{ did: "switched" }, { did: "gave-back" }]);
  expect(tokenIn(there)).toBe("access-own");
});

test("which account a machine is on is the user's alone", async () => {
  const app = new Hono<{ Variables: { agentSession: string } }>()
    .use(async (c, next) => {
      c.set("agentSession", "an-agent");
      await next();
    })
    .route("/", claudeAccountRoutes({ share: server().share } as never));
  expect((await app.request("/machines")).status).toBe(403);
  expect((await app.request("/machines/a", { method: "PUT", body: '{"own":true}' })).status).toBe(403);
});
