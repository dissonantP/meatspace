import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, expect, test } from "vitest";
import { listenOwnerSocket } from "../net/owner-socket";
import { type ClientConfig, loadClientConfig } from "./config";
import { linkedRoutes, meatspaceFolder, meatspaceHere } from "./local-meatspace";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "lm-")));
const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

const config = (more: Partial<ClientConfig> = {}): ClientConfig => ({
  folders: ["/"],
  terminals: true,
  loosestMode: "auto",
  sharedInstructions: false,
  sharedCode: false,
  claudeAccounts: false,
  meatspaceLink: true,
  sitesListen: "127.0.0.1:8466",
  ...more,
});

test("only the link socket is passed on, and only while its owner allows it", async () => {
  const meatspace = temp();
  writeFileSync(join(meatspace, "settings.json"), "{}");
  expect(await meatspaceHere(config({ meatspace }))).toBe("unreachable");
  const app = new Hono()
    .post("/v1/sync", async (c) => c.json({ got: await c.req.json() }))
    .get("/api/spaces", (c) => c.text("the app's API"));
  const server = listenOwnerSocket(join(meatspace, "link.sock"), app.fetch);
  closing.push(() => server.close());
  await new Promise((r) => server.once("listening", r));
  const through = (path: string, to = config({ meatspace })) =>
    linkedRoutes(to).request(path, { method: "POST", body: '{"a":1}' });
  expect(await (await through("/v1/sync")).json()).toEqual({ got: { a: 1 } });
  expect((await through("/v1/../api/spaces")).status).toBe(404);
  expect((await through("/api/spaces")).status).toBe(404);
  // One that's down is worth asking again; one that's kept out isn't (below).
  server.close();
  expect((await through("/v1/sync")).status).toBe(503);
  for (const off of [{ terminals: false }, { meatspaceLink: false }]) {
    expect(await meatspaceHere(config({ meatspace, ...off }))).toBe("unreachable");
    expect((await through("/v1/sync", config({ meatspace, ...off }))).status).toBe(404);
  }
});

test("a Meatspace is found by its service or its usual folder", () => {
  const home = temp();
  expect(meatspaceFolder(undefined, home, {})).toBeUndefined();
  const xdg = temp();
  mkdirSync(join(xdg, "meatspace"));
  writeFileSync(join(xdg, "meatspace", "settings.json"), "{}");
  expect(meatspaceFolder(undefined, home, { XDG_CONFIG_HOME: xdg })).toBe(join(xdg, "meatspace"));
  mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
  writeFileSync(join(home, ".config", "systemd", "user", "meatspace.service"), "Environment=MEATSPACE_CONFIG=/srv/m\n");
  expect(meatspaceFolder(undefined, home, {})).toBe("/srv/m");
});

test("installing the client where a Meatspace runs leaves Claude on its own login", () => {
  const setUp = (runsOne: boolean) => {
    const home = temp();
    const dir = join(home, "client");
    if (runsOne) {
      mkdirSync(join(home, ".config", "meatspace"), { recursive: true });
      writeFileSync(join(home, ".config", "meatspace", "settings.json"), "{}");
    }
    const main = join(import.meta.dirname, "main.ts");
    execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), main, "setup", "--claude-accounts"], {
      env: { PATH: process.env.PATH, HOME: home, MEATSPACE_CLIENT_DIR: dir },
    });
    return loadClientConfig(dir)?.claudeAccounts;
  };
  expect(setUp(false)).toBe(true);
  expect(setUp(true)).toBe(false);
  // It starts the client twice, which takes seconds on a busy machine.
}, 60_000);
