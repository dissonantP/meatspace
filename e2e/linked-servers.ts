// Throwaway Meatspaces on this machine, each with a home, runtime folder, config and port of its own, linked by a local
// command in place of SSH. The command runs what the other's authorized_keys line would, so that everything but SSH
// itself is what runs for real.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page, request } from "@playwright/test";
import { ownServer } from "./own-server";

const root = join(import.meta.dirname, "..");
export const password = "long enough to pass";

export type Server = ReturnType<typeof ownServer> & { api: APIRequestContext };
export type Link = {
  id: string;
  name: string;
  reachable: boolean;
  command?: string[];
  key?: string;
  spaces: { name: string }[];
};

/** The file the stand-in for SSH runs, the one saying what serves the link, and the one that takes it down. */
export const linkFiles = (folder: string, name: string) => ({
  wrapper: join(folder, `${name}.sh`),
  serve: join(folder, `${name}.serve`),
  down: join(folder, `${name}.down`),
});

export async function started(port: number, { hc = "" } = {}): Promise<Server> {
  const server = ownServer(port, { home: true, level: "full", hc });
  server.logIn();
  await server.start();
  const token = new URL(server.setupLink() as string).searchParams.get("setup");
  const api = await request.newContext({ baseURL: server.base });
  expect((await api.post("/api/setup/password", { data: { token, password } })).ok()).toBe(true);
  // Its first run is done.
  await api.post("/api/setup/done", { data: {} }).catch(() => undefined);
  // Its first run, so the App opens on its pages.
  expect((await api.post("/api/setup/finish")).ok()).toBe(true);
  return { ...server, api };
}

export async function json<T = never>(res: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  expect(res.ok(), `${res.url()}: ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const linksOf = async (server: Server) => json<Link[]>(await server.api.get("/api/linked"));
export const linkNamed = async (server: Server, name: string) =>
  (await linksOf(server)).find((l) => l.name === name) as Link;

/** Makes the stand-in for SSH run what serves the accepting side's link. */
export function serves(folder: string, name: string, command: string[]) {
  const [, , socket, id] = command;
  const run = `exec ${root}/node_modules/.bin/tsx ${root}/server/src/linked/serve.ts ${socket} ${id}`;
  writeFileSync(linkFiles(folder, name).serve, run);
}

/** A link from `dialer` to `acceptor` made through the API, as the App would. */
export async function linkUp(folder: string, dialer: Server, acceptor: Server, name: string, there: string) {
  const { wrapper, serve, down } = linkFiles(folder, name);
  writeFileSync(wrapper, `[ -e ${down} ] && exit 1\n[ -e ${serve} ] || exit 1\n. ${serve}\n`);
  const dialled = await json<Link>(
    await dialer.api.post("/api/linked", { data: { kind: "dial", name, command: ["sh", wrapper] } }),
  );
  const accepted = await json<Link>(
    await acceptor.api.post("/api/linked", { data: { kind: "accept", name: there, key: dialled.key } }),
  );
  serves(folder, name, accepted.command as string[]);
  return { dialled, accepted };
}

export async function logIn(page: Page, server: Server) {
  await page.context().clearCookies();
  const res = await page.request.post(`${server.base}/api/login`, { data: { password } });
  expect(res.ok()).toBe(true);
}
