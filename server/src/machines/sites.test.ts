import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { forget, saveClientConfig } from "../client/config";
import { run } from "../client/run";
import { Machines } from "./machines";
import { type Delivered, MachineSites } from "./sites";
import type { SiteThere } from "./sites-api";
import { fakeBox } from "./testing/box";

// Sites on another machine, from Meatspace to the real process that serves them there.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const waitFor = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 20_000, interval: 50 });
const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), name)));
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

let program: string;
beforeAll(() => {
  program = join(temp("sites-process-"), "sites.mjs");
  buildSync({
    stdin: {
      contents: 'import { serveSites } from "./sites-process"; serveSites();',
      resolveDir: join(import.meta.dirname, "../client"),
    },
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["esbuild"],
    outfile: program,
    logLevel: "warning",
    banner: { js: "import { createRequire as r } from 'node:module'; const require = r(import.meta.url);" },
  });
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

/** A machine with one space's Site, its client, and a Meatspace that takes the Site's messages as `answer` says. */
async function setup() {
  const box = fakeBox();
  const root = temp("sites-space-");
  mkdirSync(join(root, "site/handlers"), { recursive: true });
  writeFileSync(join(root, "site/index.html"), "<p>hello</p>");
  writeFileSync(
    join(root, "site/handlers/say.js"),
    "export default async ({ request, agent }) => { await agent.send(await request.text()); };",
  );
  writeFileSync(join(root, "site/handlers/big.js"), 'export default ({ agent }) => agent.send("x".repeat(100_001));');
  writeFileSync(
    join(root, "site/commands.json"),
    JSON.stringify({ long: { run: ["sh", "-c", "echo $$; exec sleep 60"] } }),
  );
  const address = `http://127.0.0.1:${await freePort()}`;
  saveClientConfig(box.dir, { folders: [root], terminals: false, sitesListen: address.slice(7) });

  const children: ReturnType<typeof fork>[] = [];
  const log = vi.fn();
  const startSites = () => {
    const child = fork(program);
    children.push(child);
    return child;
  };
  const start = () => {
    const stop = new AbortController();
    const running = run(box.dir, { log, signal: stop.signal, startSites });
    const end = async () => {
      stop.abort();
      await running;
    };
    cleanups.push(end);
    return end;
  };

  const space = randomUUID();
  const now = {
    sites: [{ space, root, site: "site" }] as SiteThere[],
    secret: "secret",
    answer: "taken" as Delivered,
  };
  const got: string[] = [];
  const taken = new Set<string>();
  const dir = temp("sites-host-");
  const connect = () => {
    const machines = new Machines(dir);
    const sites = new MachineSites({
      machines,
      on: () => now.sites,
      secret: () => now.secret,
      addressOf: () => address,
      // One can come twice, if the connection goes before the client hears it was taken.
      deliver: async (_, { id, text }) => {
        if (!taken.has(id)) got.push(text);
        taken.add(id);
        return now.answer;
      },
    });
    machines.set("box", box.prefix);
    const close = () => {
      sites.close();
      machines.close();
    };
    cleanups.push(close);
    return { machines, sites, close };
  };
  const status = async (url: string) => (await fetch(url).catch(() => undefined))?.status;
  const waiting = () => {
    const file = join(box.dir, "messages.json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).waiting.length : 0;
  };
  const opened = async (sites: MachineSites) => {
    const url = (await sites.address(space, "box")) as string;
    await waitFor(async () => expect(await status(url)).toBe(200));
    return url;
  };
  return { box, root, space, now, startSites, got, children, log, start, connect, status, waiting, opened };
}

test("a Site is served by its machine, also while Meatspace is away, and its messages are kept until it's back", async () => {
  const { got, start, connect, status, waiting, opened } = await setup();
  const end = start();
  const first = connect();
  const url = await opened(first.sites);
  expect(await (await fetch(url)).text()).toContain("<p>hello</p>");
  const say = (body: string) => fetch(`${url}handlers/say`, { method: "POST", body });
  expect((await say("one")).status).toBe(204);
  await waitFor(() => expect(got).toEqual(["one"]));
  await waitFor(() => expect(waiting()).toBe(0));

  first.close();
  expect((await say("two")).status).toBe(204);
  expect((await say("three")).status).toBe(204);
  expect(waiting()).toBe(2);
  // The client starts again too, and serves what it knew.
  await end();
  await waitFor(async () => expect(await status(url)).toBeUndefined());
  start();
  await waitFor(async () => expect(await status(url)).toBe(200));
  connect();
  await waitFor(() => expect(got).toEqual(["one", "two", "three"]));
  await waitFor(() => expect(waiting()).toBe(0));
});

test("a message that can't be delivered stays, holds up no other, and one for nothing goes", async () => {
  const { root, now, got, start, connect, status, waiting, opened } = await setup();
  start();
  const { sites } = connect();
  const url = await opened(sites);
  const say = (body: string) => fetch(`${url}handlers/say`, { method: "POST", body });
  now.answer = "later";
  await say("stays");
  await waitFor(() => expect(got).toEqual(["stays"]));
  now.answer = "dropped";
  const other = randomUUID();
  now.sites = [...now.sites, { space: other, root, site: "site" }];
  const there = (await sites.address(other, "box")) as string;
  await waitFor(async () => expect(await status(there)).toBe(200));
  // One after it for the same agent waits behind it.
  await say("after it");
  await fetch(`${there}handlers/say`, { method: "POST", body: "goes" });
  await waitFor(() => expect(got).toEqual(["stays", "goes"]));
  await waitFor(() => expect(waiting()).toBe(2));
  // Too long a one goes nowhere near the client.
  const big = await fetch(`${url}handlers/big`, { method: "POST" });
  expect([big.status, await big.text()]).toEqual([500, "a message is text, of at most 100000 characters"]);
});

test("the Sites' process ending ends nothing else, and it's started again; without Sites there's none", async () => {
  const { box, now, startSites, children, log, start, connect, status, opened } = await setup();
  start();
  const { machines, sites } = connect();
  const url = await opened(sites);
  const { body } = await fetch(`${url}commands/long`, { method: "POST" });
  const line = await body?.getReader().read();
  const pid = Number(JSON.parse(Buffer.from(line?.value ?? []).toString()).stdout);
  process.kill(pid, 0);
  children[0]?.kill("SIGKILL");
  // What ran for them goes too.
  await waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  await waitFor(() => expect(children).toHaveLength(2));
  await waitFor(async () => expect(await status(url)).toBe(200));
  expect(machines.connected("box")).toBe(true);
  expect(log.mock.calls.flat().join("\n")).toContain("their process ended (SIGKILL)");

  // A second client doesn't start, nor a second such process.
  await expect(run(box.dir, { log, startSites })).rejects.toThrow("already running");
  expect(children).toHaveLength(2);

  // Another password ends the addresses there are; opening one tells the machine.
  now.secret = "changed";
  const next = await opened(sites);
  expect(await status(url)).toBe(403);
  // And a deleted Site is gone.
  now.sites = [];
  await sites.address("x", "box");
  await waitFor(async () => expect(await status(next)).toBeUndefined());
  await waitFor(() => expect(children[1]?.signalCode ?? children[1]?.exitCode).not.toBeNull());

  now.sites = [{ space: randomUUID(), root: box.dir, site: "site" }];
  await sites.address("x", "box");
  await waitFor(() => expect(children).toHaveLength(3));
  // What a Meatspace left here goes with it.
  forget(box.dir);
  await waitFor(() => expect(existsSync(join(box.dir, "sites.json"))).toBe(false));
});

test("a machine that's let go serves no Sites any more, and does again once it's back", async () => {
  const { box, start, connect, status, opened } = await setup();
  start();
  const { machines, sites } = connect();
  const url = await opened(sites);
  machines.set("box");
  await waitFor(async () => expect(await status(url)).toBeUndefined());
  machines.set("box", box.prefix);
  await waitFor(async () => expect(await status(url)).toBe(200));
});
