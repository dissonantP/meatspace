import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect } from "@playwright/test";
import { buildSync } from "esbuild";
import { saveClientConfig } from "../server/src/client/config";
import { run } from "../server/src/client/run";
import { Machines } from "../server/src/machines/machines";
import { MachineSites } from "../server/src/machines/sites";
import { fakeBox } from "../server/src/machines/testing/box";

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), name)));
const freePort = () =>
  new Promise<number>((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

let cleanup: (() => Promise<void>) | undefined;
/** Stops what serveSites started. */
export const stopSites = () => cleanup?.();

/** A real client serving two Sites of the same `pages`, and the server's side that gives their addresses. */
export async function serveSites(pages: Record<string, string>) {
  const program = join(temp("sites-process-"), "sites.mjs");
  buildSync({
    stdin: {
      contents: 'import { serveSites } from "./sites-process"; serveSites();',
      resolveDir: resolve("server/src/client"),
    },
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["esbuild"],
    outfile: program,
    logLevel: "warning",
    banner: { js: "import { createRequire as r } from 'node:module'; const require = r(import.meta.url);" },
  });
  const box = fakeBox();
  const sites = [randomUUID(), randomUUID()].map((space) => {
    const root = temp("sites-space-");
    for (const [name, text] of Object.entries(pages)) {
      mkdirSync(dirname(join(root, "site", name)), { recursive: true });
      writeFileSync(join(root, "site", name), text);
    }
    return { space, root, site: "site" };
  });
  const address = `http://127.0.0.1:${await freePort()}`;
  saveClientConfig(box.dir, {
    folders: sites.map((s) => s.root),
    terminals: false,
    sitesListen: address.slice(7),
  });
  const stop = new AbortController();
  const running = run(box.dir, { log: () => undefined, signal: stop.signal, startSites: () => fork(program) });
  const machines = new Machines(temp("sites-host-"));
  const state = { secret: "secret" };
  const host = new MachineSites({
    machines,
    on: () => sites,
    secret: () => state.secret,
    addressOf: () => address,
    deliver: async () => "taken",
  });
  machines.set("box", box.prefix);
  cleanup = async () => {
    host.close();
    machines.close();
    stop.abort();
    await running;
  };
  const addressOf = async (n = 0) => (await host.address((sites[n] as (typeof sites)[number]).space, "box")) as string;
  await expect.poll(async () => (await fetch(await addressOf()).catch(() => undefined))?.status).toBe(200);
  return { addressOf, state };
}
