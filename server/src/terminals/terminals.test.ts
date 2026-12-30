import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { HOME_SPACE_ID, Terminal } from "@meatspace/shared";
import { afterAll, describe, expect, test, vi } from "vitest";
import WebSocket from "ws";
import { AgentTokens } from "../agent-api/tokens";
import { FolderError } from "../agents/registry";
import { makeTestAgents } from "../agents/testing/fake";
import { createApp } from "../app";
import { hasSessionCookie } from "../auth/session";
import { makeTestAuth, sessionCookie } from "../auth/testing";
import { commandWork } from "../hosts/work";
import { SpaceFolders } from "../spaces/folders";
import { SpaceStore } from "../spaces/store";
import { makeTestSpaceAgents } from "../spaces/testing";
import { remoteShell } from "./remote";
import { terminalRoutes } from "./routes";
import {
  attachTerminalSockets,
  CLOSE_LIFETIME,
  CLOSE_LOGGED_OUT,
  CLOSE_TERMINAL_ENDED,
  type TerminalSockets,
} from "./socket";
import { FakeTerminalBackend } from "./testing/fake";

type LinkedPart = NonNullable<Parameters<typeof createApp>[0]["linked"]>;

const auth = await makeTestAuth();
const terminals = new FakeTerminalBackend();
const kit = makeTestAgents();
const store = new SpaceStore(kit.dir, () => ({}));
const folders = new SpaceFolders(store, {
  attachments: "/tmp/meatspace-test-attachments",
  root: () => join(kit.dir, "spaces"),
  resolveFolder: (path, host) => kit.agents.resolveFolder(path, host),
  checkHost: (host) => kit.agents.checkHost(host),
  remote: (host) => kit.agents.remoteFolders(host),
});
const spaceAgents = makeTestSpaceAgents(kit, store, folders);
const app = createApp({ auth, ...kit, spaces: { store, folders }, spaceAgents, terminals });
const cookie = await sessionCookie(auth.secret, Date.now() + 60_000);
const json = { cookie, "content-type": "application/json", origin: "http://localhost" };

const create = (body: unknown) =>
  app.request("/api/terminals", { method: "POST", headers: json, body: JSON.stringify(body) });
const list = async (query = "") =>
  Terminal.array().parse(await (await app.request(`/api/terminals${query}`, { headers: json })).json());

describe("/api/terminals", () => {
  test("needs a login", async () => {
    expect((await app.request("/api/terminals")).status).toBe(401);
  });

  test("create, list, get, delete", async () => {
    const res = await create({ spaceId: HOME_SPACE_ID, name: "build", cwd: "/tmp" });
    expect(res.status).toBe(201);
    const t = Terminal.parse(await res.json());
    expect(t).toMatchObject({ name: "build", cwd: "/tmp", spaceId: HOME_SPACE_ID });
    expect(await list()).toContainEqual(t);
    expect(await (await app.request(`/api/terminals/${t.id}`, { headers: json })).json()).toEqual(t);
    expect((await app.request(`/api/terminals/${t.id}`, { method: "DELETE", headers: json })).status).toBe(204);
    expect((await app.request(`/api/terminals/${t.id}`, { headers: json })).status).toBe(404);
    expect((await app.request(`/api/terminals/${t.id}`, { method: "DELETE", headers: json })).status).toBe(404);
  });

  test("a terminal starts in its space's folder unless given another, and lists by space", async () => {
    const space = store.create({ parentId: HOME_SPACE_ID, name: "Shells" });
    const inSpace = Terminal.parse(await (await create({ spaceId: space.id })).json());
    // Its Auto folder is made for it.
    const folder = store.get(space.id).settings.folder?.path;
    expect(folder).toMatch(/\/spaces\/shells-[0-9a-f]{4}$/);
    expect(inSpace).toMatchObject({ spaceId: space.id, cwd: folder });
    const elsewhere = Terminal.parse(await (await create({ spaceId: space.id, cwd: "/var" })).json());
    expect(elsewhere).toMatchObject({ spaceId: space.id, cwd: "/var" });
    const atHome = Terminal.parse(await (await create({ spaceId: HOME_SPACE_ID, cwd: "/tmp" })).json());
    expect((await list(`?space=${space.id}`)).map((t) => t.id)).toEqual([inSpace.id, elsewhere.id]);
    expect((await list(`?space=${HOME_SPACE_ID}`)).map((t) => t.id)).toContain(atHome.id);
  });

  test("deleting a space ends its terminals and its subspaces', and no others", async () => {
    const top = store.create({ parentId: HOME_SPACE_ID, name: "Top" });
    const sub = store.create({ parentId: top.id, name: "Sub" });
    const [inTop, inSub, atHome] = await Promise.all(
      [top.id, sub.id, HOME_SPACE_ID].map(async (spaceId) =>
        Terminal.parse(await (await create({ spaceId, cwd: "/tmp" })).json()),
      ),
    );
    const res = await app.request(`/api/spaces/${top.id}`, { method: "DELETE", headers: json });
    expect(res.status).toBe(204);
    const ids = (await list()).map((t) => t.id);
    expect(ids).toContain(atHome?.id);
    expect(ids).not.toContain(inTop?.id);
    expect(ids).not.toContain(inSub?.id);
  });

  test("every terminal has a space: none, or one that isn't there, is refused", async () => {
    expect((await create({ cwd: "/tmp" })).status).toBe(400);
    const res = await app.request("/api/terminals", {
      method: "POST",
      headers: { cookie, origin: "http://localhost" },
    });
    expect(res.status).toBe(400);
    expect((await create({ spaceId: "nope", cwd: "/tmp" })).status).toBe(404);
    expect((await create({ spaceId: "nope" })).status).toBe(404);
  });

  test("bad names, relative folders and missing folders are 400; names are any line, and change", async () => {
    const at = { spaceId: HOME_SPACE_ID, cwd: "/tmp" };
    expect((await create({ ...at, name: "two\nlines" })).status).toBe(400);
    expect((await create({ ...at, name: " " })).status).toBe(400);
    expect((await create({ ...at, cwd: "relative" })).status).toBe(400);
    expect((await create({ ...at, cwd: "/tmp/missing" })).status).toBe(400);
    const a = Terminal.parse(await (await create({ ...at, name: "Dev server" })).json());
    const b = Terminal.parse(await (await create({ ...at, name: "Dev server" })).json());
    expect([a.name, b.name]).toEqual(["Dev server", "Dev server"]);
    const rename = (id: string, body: unknown) =>
      app.request(`/api/terminals/${id}`, { method: "PATCH", headers: json, body: JSON.stringify(body) });
    const renamed = await rename(a.id, { name: " Tests " });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ id: a.id, name: "Tests" });
    expect((await rename(a.id, { name: "" })).status).toBe(400);
    expect((await rename("t999", { name: "x" })).status).toBe(404);
  });

  test("a space on another host gets its shell there, in its folder, through the host's prefix", async () => {
    const remote = new FakeTerminalBackend();
    // `box` is reached by `env`, which runs its commands (the folder check too) on this machine.
    const routes = terminalRoutes(remote, store, folders, {
      resolveFolder: (path) => path,
      work: (host, unless) => {
        if (host !== "box") throw new FolderError(`${host} has no command prefix in settings, so ${unless}`);
        return commandWork(["env"]);
      },
    });
    const post = (body: unknown) => routes.request("/", { method: "POST", headers: json, body: JSON.stringify(body) });
    const onBox = store.create({
      parentId: HOME_SPACE_ID,
      name: "On box",
      settings: { host: "box", folder: { kind: "existing", path: kit.dir } },
    });
    const t = Terminal.parse(await (await post({ spaceId: onBox.id })).json());
    expect(t).toMatchObject({ cwd: kit.dir, foreground: "" });
    expect(remote.remoteArgv.get(t.id)).toEqual(remoteShell(["env"], kit.dir));
    const missing = await post({ spaceId: onBox.id, cwd: join(kit.dir, "nowhere") });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: `there's no folder ${join(kit.dir, "nowhere")}` });
    const noPrefix = store.create({
      parentId: HOME_SPACE_ID,
      name: "On bare",
      settings: { host: "bare", folder: { kind: "existing", path: kit.dir } },
    });
    expect(await (await post({ spaceId: noPrefix.id })).json()).toEqual({
      error: "bare has no command prefix in settings, so terminals can't be opened there",
    });
  });
});

describe("an agent, with its own token", async () => {
  const space = store.create({ parentId: HOME_SPACE_ID, name: "Agent's" });
  const agent = await kit.agents.create(kit.dir, { spaceId: space.id });
  const agentTokens = new AgentTokens((id) => kit.agents.get(id) !== undefined);
  const call = vi.fn();
  const change = vi.fn();
  const linked = { admin: { change }, others: { call } } as unknown as LinkedPart;
  const withLinks = createApp({ auth, ...kit, spaces: { store, folders }, terminals, agentTokens, linked });
  const as = (method: string, path: string, body?: unknown) =>
    withLinks.request(path, {
      method,
      headers: { authorization: `Bearer ${agentTokens.of(agent.id)}`, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  test.each<[string, string, (object | undefined)?]>([
    // The side that operates: nothing over a link, a terminal's listing, opening or typing among it.
    ["GET", "/api/linked/l1/api/terminals"],
    ["POST", "/api/linked/l1/api/terminals", { spaceId: HOME_SPACE_ID }],
    ["GET", "/api/linked/l1/api/terminals/t1/output"],
    ["POST", "/api/linked/l1/api/terminals/t1/input", { data: "bHMK" }],
    // The switch is the user's to turn on.
    ["PATCH", "/api/linked/l1", { gives: { spaces: "all", level: "full", terminals: true } }],
    // The side asked: the routes a link's stream is made of aren't an agent's.
    ["GET", "/api/terminals/t1/output"],
    ["POST", "/api/terminals/t1/input", { data: "bHMK" }],
    ["POST", "/api/terminals/t1/size", { cols: 80, rows: 24 }],
  ])("is refused %s %s", async (method, path, body) => {
    expect((await as(method, path, body)).status).toBe(403);
    expect(call).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });

  test("can't open the live stream of a linked terminal, which takes the user's login", async () => {
    const attach = vi.fn();
    const server = serve({ fetch: withLinks.fetch, hostname: "127.0.0.1", port: 0 });
    await new Promise((r) => server.once("listening", r));
    const { port } = server.address() as AddressInfo;
    const sockets = attachTerminalSockets(
      server,
      terminals,
      { loggedIn: (req) => hasSessionCookie(req.headers.cookie, auth.secret) },
      undefined,
      () => ({ get: async () => true, attach }),
    );
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/linked/l1/api/terminals/t1/stream`, {
      headers: { authorization: `Bearer ${agentTokens.of(agent.id)}`, origin: `http://127.0.0.1:${port}` },
    });
    const status = await new Promise((resolve) => ws.on("unexpected-response", (_, res) => resolve(res.statusCode)));
    expect(status).toBe(401);
    expect(attach).not.toHaveBeenCalled();
    sockets.closeAll();
    server.close();
  });
});

/** The app on a real port with terminal sockets attached, closing each socket after `lifetimeMs`. */
async function listen(lifetimeMs?: number) {
  // Wired like main.ts: a logout closes every socket.
  let sockets: TerminalSockets | undefined;
  const app = createApp({ auth, ...kit, spaces: { store, folders }, terminals, onLogout: () => sockets?.closeAll() });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address() as AddressInfo;
  sockets = attachTerminalSockets(
    server,
    terminals,
    { loggedIn: (req) => hasSessionCookie(req.headers.cookie, auth.secret) },
    lifetimeMs,
  );
  afterAll(() => {
    sockets.closeAll();
    server.close();
  });
  return port;
}

describe("the terminal WebSocket", async () => {
  const port = await listen();
  const shortLived = await listen(300);
  const origin = `http://127.0.0.1:${port}`;

  /** Opens a socket; resolves with its status on refusal, or the open socket and its output. */
  const open = (id: string, headers: Record<string, string> = { cookie, origin }, on = port) =>
    new Promise<{ status?: number; ws?: WebSocket; output: () => string; closed: Promise<number> }>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${on}/api/terminals/${id}/stream`, { headers });
      let text = "";
      ws.on("message", (data: Buffer) => {
        text += data.toString("utf8");
      });
      const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
      ws.on("unexpected-response", (_req, res) => resolve({ status: res.statusCode, output: () => "", closed }));
      ws.on("open", () => resolve({ ws, output: () => text, closed }));
    });

  const shell = async () => Terminal.parse(await (await create({ spaceId: HOME_SPACE_ID, cwd: "/tmp" })).json());

  test("refuses no login, another origin, and unknown terminals", async () => {
    const t = await shell();
    expect((await open(t.id, { origin })).status).toBe(401);
    const expired = await sessionCookie(auth.secret, Date.now() - 1);
    expect((await open(t.id, { cookie: expired, origin })).status).toBe(401);
    expect((await open(t.id, { cookie, origin: "http://evil.example" })).status).toBe(403);
    expect((await open(t.id, { cookie })).status).toBe(403);
    expect((await open("t999")).status).toBe(404);
  });

  test("the Origin must match in scheme, host and port", async () => {
    const t = await shell();
    const https = `https://127.0.0.1:${port}`;
    expect((await open(t.id, { cookie, origin: https })).status).toBe(403);
    expect((await open(t.id, { cookie, origin: `http://127.0.0.1:${port + 1}` })).status).toBe(403);
    // Behind Traefik the site is https (Traefik says `wss` on an upgrade): an http page is refused,
    // the https one connects.
    for (const proto of ["wss", "https"]) {
      const proxied = { cookie, "x-forwarded-proto": proto };
      expect((await open(t.id, { ...proxied, origin })).status).toBe(403);
      const ok = await open(t.id, { ...proxied, origin: https });
      expect(ok.ws).toBeDefined();
      ok.ws?.close();
    }
    // The scheme is compared case-insensitively.
    const loud = await open(t.id, { cookie, origin: `HTTP://127.0.0.1:${port}` });
    expect(loud.ws).toBeDefined();
    loud.ws?.close();
  });

  test("a logout closes every open socket at once", async () => {
    const a = await open((await shell()).id);
    const b = await open((await shell()).id);
    const out = await fetch(`${origin}/api/logout`, { method: "POST", headers: { cookie, origin } });
    expect(out.status).toBe(204);
    expect(await a.closed).toBe(CLOSE_LOGGED_OUT);
    expect(await b.closed).toBe(CLOSE_LOGGED_OUT);
  });

  test("types, leaves, comes back to the same screen, resizes", async () => {
    const t = await shell();
    const first = await open(t.id);
    first.ws?.send(Buffer.from("ls\r"), { binary: true });
    await expect.poll(first.output).toContain("ls\r");
    first.ws?.close();
    await first.closed;

    const second = await open(t.id);
    await expect.poll(second.output).toContain("$ ls\r");
    second.ws?.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
    await expect.poll(async () => (await terminals.get(t.id))?.cols).toBe(120);
    // A malformed resize is ignored.
    second.ws?.send(JSON.stringify({ type: "resize", cols: 0, rows: 40 }));
    second.ws?.close();
  });

  test("closes with 'ended' when the terminal ends", async () => {
    const t = await shell();
    const s = await open(t.id);
    await terminals.kill(t.id);
    expect(await s.closed).toBe(CLOSE_TERMINAL_ENDED);
  });

  test("closes at the stream lifetime, so the browser reconnects and its login is checked again", async () => {
    const t = await shell();
    const s = await open(t.id, { cookie, origin: `http://127.0.0.1:${shortLived}` }, shortLived);
    expect(await s.closed).toBe(CLOSE_LIFETIME);
  });
});
