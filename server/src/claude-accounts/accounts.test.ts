import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADD_ACCOUNT_TERMINAL, ClaudeAccountList } from "@meatspace/shared";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, test } from "vitest";
import { workRoutes } from "../client/work";
import type { MachineRecords } from "../machines/work-api";
import { openRegular } from "../spaces/docs";
import type { TerminalBackend } from "../terminals/backend";
import { terminalRoutes } from "../terminals/routes";
import { ClaudeAccounts } from "./accounts";
import { claudePaths, isPrivatePath } from "./paths";
import { claudeAccountRoutes } from "./routes";
import { AccountWatch } from "./watch";

// Made-up logins in a throwaway home: the real ones are never looked at.
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "accounts-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const paths = () => claudePaths({}, home);
const accounts = () => new ClaudeAccounts(paths(), "linux");
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const tokens = (who: string) => ({
  accessToken: `access-${who}`,
  refreshToken: `refresh-${who}`,
  subscriptionType: "max",
  accountUuid: `uuid-${who}`,
  organizationUuid: `org-${who}`,
});
const account = (who: string) => ({
  accountUuid: `uuid-${who}`,
  organizationUuid: `org-${who}`,
  emailAddress: `${who}@example.com`,
});

function logIn(who: string, dir = paths().claudeDir, claudeJson = paths().claudeJson) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: tokens(who), mcpOAuth: { kept: 1 } }));
  writeFileSync(claudeJson, JSON.stringify({ oauthAccount: account(who), projects: { kept: 1 } }));
}

function add(who: string) {
  const dir = accounts().startAdd();
  logIn(who, dir, join(dir, ".claude.json"));
  return dir;
}

const emails = async () => (await accounts().list()).accounts.map((a) => `${a.email}${a.live ? "*" : ""}`);
const idOf = async (email: string) => (await accounts().list()).accounts.find((a) => a.email === email)?.id ?? "";

test("saves the live login, takes in an added one, and switches both ways keeping the other keys", async () => {
  logIn("one");
  const dir = add("two");
  expect(await emails()).toEqual(["one@example.com*", "two@example.com"]);
  expect(existsSync(dir)).toBe(false);

  await accounts().switch(await idOf("two@example.com"));
  expect(json(paths().credentials)).toEqual({ claudeAiOauth: tokens("two"), mcpOAuth: { kept: 1 } });
  expect(json(paths().claudeJson)).toEqual({ oauthAccount: account("two"), projects: { kept: 1 } });
  expect(await emails()).toEqual(["one@example.com", "two@example.com*"]);

  await accounts().switch(await idOf("one@example.com"));
  expect(json(paths().credentials).claudeAiOauth).toEqual(tokens("one"));
});

test("the list carries no tokens, and the store is the user's alone", async () => {
  logIn("one");
  const list = await accounts().list();
  expect(JSON.stringify(list)).not.toMatch(/access-|refresh-|uuid-/);
  expect(statSync(paths().store).mode & 0o777).toBe(0o700);
  expect(statSync(join(paths().store, `${list.accounts[0]?.id}.json`)).mode & 0o777).toBe(0o600);
});

test("a renewed token is what's saved", async () => {
  logIn("one");
  await accounts().list();
  const renewed = { ...tokens("one"), refreshToken: "refresh-one-2" };
  writeFileSync(paths().credentials, JSON.stringify({ claudeAiOauth: renewed }));
  add("two");
  await accounts().list();
  await accounts().switch(await idOf("two@example.com"));
  await accounts().switch(await idOf("one@example.com"));
  expect(json(paths().credentials).claudeAiOauth).toEqual(renewed);
});

test("an account name written back by a just-started agent is put right", async () => {
  logIn("one");
  add("two");
  await accounts().list();
  await accounts().switch(await idOf("two@example.com"));
  writeFileSync(paths().claudeJson, JSON.stringify({ oauthAccount: account("one") }));
  expect(await emails()).toEqual(["one@example.com", "two@example.com*"]);
  expect(json(paths().claudeJson).oauthAccount).toEqual(account("two"));
  await accounts().switch(await idOf("one@example.com"));
  expect(json(paths().credentials).claudeAiOauth).toEqual(tokens("one"));
});

test("removes another account, never the live one", async () => {
  logIn("one");
  add("two");
  await accounts().list();
  await expect(accounts().remove(await idOf("one@example.com"))).rejects.toThrow("in use");
  await accounts().remove(await idOf("two@example.com"));
  expect(await emails()).toEqual(["one@example.com*"]);
});

test("an unfinished add is kept for an hour", async () => {
  const dir = accounts().startAdd();
  await accounts().list();
  expect(existsSync(dir)).toBe(true);
  const old = new Date(Date.now() - 2 * 3600_000);
  utimesSync(dir, old, old);
  await accounts().list();
  expect(existsSync(dir)).toBe(false);
});

test("takes over a lock left behind, and waits out one that's held", async () => {
  logIn("one");
  const lock = join(paths().claudeDir, ".oauth_refresh.lock");
  mkdirSync(lock);
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  expect(await emails()).toEqual(["one@example.com*"]);
  expect(existsSync(lock)).toBe(false);

  mkdirSync(lock);
  let done = false;
  const listing = accounts()
    .list()
    .then(() => {
      done = true;
    });
  await new Promise((r) => setTimeout(r, 300));
  expect(done).toBe(false);
  rmSync(lock, { recursive: true });
  await listing;
});

test("won't use a store others can open, and says nothing of a broken file's text", async () => {
  logIn("one");
  mkdirSync(paths().store);
  chmodSync(paths().store, 0o755);
  await expect(accounts().list()).rejects.toThrow("no one else");
  chmodSync(paths().store, 0o700);
  writeFileSync(paths().credentials, '{"claudeAiOauth": "secret-text');
  const failed = await accounts()
    .list()
    .catch((e: Error) => e.message);
  expect(failed).not.toContain("secret-text");
});

test("logins are private however they're reached", () => {
  logIn("one");
  const private_ = (path: string) => isPrivatePath(path, {}, home);
  expect(private_(paths().credentials)).toBe(true);
  expect(private_(paths().claudeJson)).toBe(true);
  expect(private_(join(paths().store, "x.json"))).toBe(true);
  expect(private_(join(home, ".claude", "CLAUDE.md"))).toBe(false);
  symlinkSync(paths().credentials, join(home, "innocent"));
  expect(private_(join(home, "innocent"))).toBe(true);
});

test("the file reader opens no saved login", () => {
  const file = join(home, ".meatspace-logins", "x.json");
  mkdirSync(join(home, ".meatspace-logins"));
  writeFileSync(file, "{}");
  expect(() => openRegular(file, "x.json", 0)).toThrow("holds a login");
});

test("the watch says when the account is another, not when it's first seen", async () => {
  logIn("one");
  add("two");
  const changed: string[] = [];
  const watch = new AccountWatch(
    () => accounts().list(),
    (host) => changed.push(host),
    () => 5,
  );
  await watch.look("local");
  expect(changed).toEqual([]);
  await accounts().switch(await idOf("two@example.com"));
  await watch.look("local");
  expect(changed).toEqual(["local"]);
  expect(watch.changedAt("local")).toBe(5);
});

test("an agent can neither see nor switch accounts, nor end the terminal one is added in", async () => {
  const terminals = {
    get: async () => ({ id: "t", name: ADD_ACCOUNT_TERMINAL }),
    kill: async () => true,
  } as unknown as TerminalBackend;
  const routes = claudeAccountRoutes({
    accounts: () => {
      throw new Error("never asked");
    },
    watch: new AccountWatch(
      () => accounts().list(),
      () => undefined,
    ),
    terminals,
    spaces: () => [],
  });
  const app = new Hono<{ Variables: { agentSession: string } }>()
    .use(async (c, next) => {
      c.set("agentSession", "an-agent");
      await next();
    })
    .route("/accounts", routes)
    .route("/terminals", terminalRoutes(terminals, {} as never, {} as never, {} as never));
  const id = "0".repeat(32);
  for (const [method, path] of [
    ["GET", "/accounts"],
    ["POST", "/accounts/add"],
    ["POST", `/accounts/${id}/switch`],
    ["DELETE", `/accounts/${id}`],
    ["DELETE", "/terminals/t"],
  ])
    expect((await app.request(path as string, { method })).status, `${method} ${path}`).toBe(403);
});

test("a machine's client does nothing with logins until its owner says so", async () => {
  const app = workRoutes([home], home, {} as MachineRecords);
  const list = await app.request("/accountsList", { method: "POST", body: "[]" });
  expect(ClaudeAccountList.parse(await list.json()).unsupported).toContain("Off on this machine");
  const switched = await app.request("/accountsSwitch", { method: "POST", body: JSON.stringify(["0".repeat(32)]) });
  expect(switched.status).toBe(400);
});

test("a new login of the live account becomes the live one", async () => {
  logIn("one");
  await accounts().list();
  const dir = accounts().startAdd();
  mkdirSync(dir, { recursive: true });
  const fresh = { ...tokens("one"), refreshToken: "refresh-again" };
  writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: fresh }));
  writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: account("one") }));
  expect((await accounts().list()).renewed).toBe(true);
  expect(json(paths().credentials)).toEqual({ claudeAiOauth: fresh, mcpOAuth: { kept: 1 } });
  expect((await accounts().list()).renewed).toBeUndefined();
});

test("tokens that are no saved account's aren't replaced", async () => {
  logIn("one");
  add("two");
  const id = await idOf("two@example.com");
  writeFileSync(paths().credentials, JSON.stringify({ claudeAiOauth: tokens("three") }));
  await expect(accounts().switch(id)).rejects.toThrow("isn't replaced");
  expect(json(paths().credentials).claudeAiOauth).toEqual(tokens("three"));
});

test("one account's tokens are never saved under another's name", async () => {
  logIn("one");
  await accounts().list();
  writeFileSync(paths().credentials, JSON.stringify({ claudeAiOauth: tokens("two") }));
  await accounts().list();
  const saved = (await accounts().list()).accounts;
  expect(saved.map((a) => [a.email, a.live])).toEqual([["one@example.com", false]]);
  expect(json(join(paths().store, `${saved[0]?.id}.json`)).claudeAiOauth).toEqual(tokens("one"));
});

test("a login file still being written is as private as the file", () => {
  expect(isPrivatePath(join(home, ".claude", ".credentials.json.tmp.0a1b"), {}, home)).toBe(true);
  expect(isPrivatePath(join(home, ".claude", "notes.json.tmp.0a1b"), {}, home)).toBe(false);
});
