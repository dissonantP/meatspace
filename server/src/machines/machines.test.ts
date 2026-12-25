import { once } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { type ClientConfig, configFile, forgetServer, loadClientConfig, saveClientConfig } from "../client/config";
import { connect, connectUrl, pair, serveOnce } from "../client/connect";
import { isRunning } from "../client/lock";
import { run } from "../client/run";
import { acceptClient, clientText, greetServer, PROTOCOL, WrongServerError } from "./handshake";
import { identityOf, loadIdentity, newKey, signText, verifyText } from "./keys";
import { answer, DisconnectedError, Link } from "./link";
import { Machines } from "./machines";
import { MACHINES_PATH } from "./path";

const temp = () => mkdtempSync(join(tmpdir(), "machines-"));
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

/** A server with its machines, on a port of its own. */
async function host({
  inUse,
  now,
  dir = temp(),
  port = 0,
  release,
}: {
  inUse?: (n: string) => boolean;
  now?: () => number;
  dir?: string;
  port?: number;
  release?: number;
} = {}) {
  const machines = new Machines(dir, inUse, now, release);
  const server = createServer((_, res) => res.end());
  machines.listen(server);
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const at = server.address() as { port: number };
  const stop = () => {
    server.closeAllConnections();
    server.close();
    for (const { name } of machines.list()) machines.disconnect(name);
  };
  cleanups.push(stop);
  return { machines, dir, url: `http://127.0.0.1:${at.port}`, port: at.port, stop };
}

const status = {
  release: 1,
  platform: "test",
  folders: ["/work"],
  terminals: false,
  loosestMode: "auto",
  autoUpdate: false,
};
const answers = () =>
  new Hono()
    .get("/status", (c) => c.json(status))
    .post("/echo", (c) => new Response(c.req.raw.body, { headers: { "x-type": c.req.header("content-type") ?? "" } }))
    .get("/slow", () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(10)) })))
    .get("/never", () => new Promise<Response>(() => undefined))
    .get("/missing", (c) => c.body(null, 204));

/** A paired client that's connected once. */
async function connected(h: Awaited<ReturnType<typeof host>>, name = "box", app = answers()) {
  const { serverKey, key } = await pair(h.url, h.machines.newCode(name).code);
  const me = identityOf(key);
  const ended = serveOnce(h.url, me, serverKey, app.fetch, () => undefined);
  await vi.waitFor(() => expect(h.machines.list().find((m) => m.name === name)?.connected).toBe(true));
  await vi.waitFor(() => expect(h.machines.list().find((m) => m.name === name)?.folders).toEqual(["/work"]));
  return { me, key, serverKey, ended };
}

test("a machine pairs with a code, connects, and answers the server", async () => {
  const h = await host();
  await connected(h);
  const { release: _, ...shown } = status;
  expect(h.machines.list()).toMatchObject([{ name: "box", paired: true, connected: true, ...shown }]);
  const big = "x".repeat(3_000_000);
  const res = await h.machines.fetch("box", "/echo", {
    method: "POST",
    body: big,
    headers: { "content-type": "text/x" },
  });
  expect(res.headers.get("x-type")).toBe("text/x");
  expect((await res.text()).length).toBe(big.length);
  expect((await h.machines.fetch("box", "/missing")).status).toBe(204);
  expect((await h.machines.fetch("box", "/other")).status).toBe(404);
});

test("both bodies stream at the same time", async () => {
  const h = await host();
  await connected(h);
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const res = await h.machines.fetch("box", "/echo", { method: "POST", body: readable });
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  for (const word of ["one", "two"]) {
    await writer.write(new TextEncoder().encode(word));
    expect(Buffer.from((await reader.read()).value as Uint8Array).toString()).toBe(word);
  }
  await writer.close();
  expect((await reader.read()).done).toBe(true);
});

test("a request can be given up, and one cut off by the connection fails", async () => {
  const h = await host();
  const { ended } = await connected(h);
  const stop = new AbortController();
  const given = h.machines.fetch("box", "/never", { signal: stop.signal });
  stop.abort(new Error("enough"));
  await expect(given).rejects.toThrow("enough");
  const cut = h.machines.fetch("box", "/never");
  const failed = expect(cut).rejects.toBeInstanceOf(DisconnectedError);
  h.machines.disconnect("box");
  await failed;
  await ended;
  await expect(h.machines.fetch("box", "/status")).rejects.toBeInstanceOf(DisconnectedError);
});

test("a code works once, for its time, and only the machine's latest one", async () => {
  let now = Date.now();
  const h = await host({ now: () => now });
  const first = h.machines.newCode("box").code;
  const second = h.machines.newCode("box").code;
  await expect(pair(h.url, first)).rejects.toMatchObject({ reason: "code" });
  await pair(h.url, second);
  await expect(pair(h.url, second)).rejects.toMatchObject({ reason: "code" });
  const late = h.machines.newCode("box").code;
  now += 16 * 60_000;
  await expect(pair(h.url, late)).rejects.toMatchObject({ reason: "code" });
  expect(() => h.machines.newCode("local")).toThrow();
});

test("a client gives its code only to the server the code names", async () => {
  const h = await host();
  const other = await host();
  const { code } = other.machines.newCode("box");
  await expect(pair(h.url, code)).rejects.toBeInstanceOf(WrongServerError);
  // Nor does a paired one say anything to another server.
  const { me, serverKey } = await connected(other);
  await expect(connect(h.url, me, { key: serverKey })).rejects.toBeInstanceOf(WrongServerError);
});

test("a client that isn't paired is refused, and so is one that was removed, at once", async () => {
  const h = await host();
  const key = { key: loadIdentity(join(h.dir, "machines-key.pem")).publicKey };
  await expect(connect(h.url, identityOf(newKey()), key)).rejects.toMatchObject({ reason: "unknown" });
  const { me, ended } = await connected(h);
  h.machines.remove("box");
  await ended;
  expect(h.machines.list()).toEqual([]);
  await expect(connect(h.url, me, key)).rejects.toMatchObject({ reason: "unknown" });
});

test("a machine spaces are on keeps its name when its client is removed, and can be paired again", async () => {
  let inUse = true;
  const h = await host({ inUse: () => inUse });
  await connected(h);
  h.machines.remove("box");
  expect(h.machines.list()).toMatchObject([{ name: "box", paired: false, connected: false }]);
  await connected(h);
  expect(h.machines.list()).toMatchObject([{ name: "box", paired: true, connected: true }]);
  // Without a client the name goes too, once no space needs it.
  h.machines.remove("box");
  expect(() => h.machines.remove("box")).toThrow("there are still spaces on box");
  inUse = false;
  h.machines.remove("box");
  expect(h.machines.list()).toEqual([]);
});

test("another machine's name can't be taken with one's own key, and a new pairing replaces the old client", async () => {
  const h = await host();
  const first = await connected(h, "box");
  const second = await connected(h, "box");
  await first.ended;
  await expect(connect(h.url, first.me, { key: first.serverKey })).rejects.toMatchObject({ reason: "unknown" });
  expect((await h.machines.fetch("box", "/status")).ok).toBe(true);
  // One client under a new name leaves the old one.
  await pair(h.url, h.machines.newCode("new-name").code, second.key);
  expect(h.machines.list().map((m) => m.name)).toEqual(["new-name"]);
});

test("a signature is good for one connection, and must be the key's own", async () => {
  const h = await host();
  const { me, serverKey } = await connected(h);
  /** Goes through the handshake with `sign` making the client's signature. */
  const tryWith = async (sign: (ours: string, theirs: string) => string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}${MACHINES_PATH}`, { allowSynchronousEvents: false });
    await once(ws, "open");
    const nonce = "a".repeat(32);
    ws.send(JSON.stringify({ nonce }));
    const { nonce: theirs } = JSON.parse(String((await once(ws, "message"))[0]));
    ws.send(JSON.stringify({ key: me.publicKey, signature: sign(nonce, theirs), protocol: PROTOCOL }));
    const verdict = JSON.parse(String((await once(ws, "message"))[0]));
    ws.terminate();
    return verdict;
  };
  let seen = "";
  const right = (ours: string, theirs: string) => {
    seen = signText(me, clientText(serverKey, ours, theirs));
    return seen;
  };
  expect(await tryWith(right)).toEqual({ name: "box" });
  expect(await tryWith(() => seen)).toEqual({ refused: "signature" });
  const stranger = identityOf(newKey());
  expect(await tryWith((o, t) => signText(stranger, clientText(serverKey, o, t)))).toEqual({
    refused: "signature",
  });
  expect(serverKey).toBe(loadIdentity(join(h.dir, "machines-key.pem")).publicKey);
});

test("a client too old for the server stays connected, to say how it is and nothing more", async () => {
  const h = await host();
  const { me, serverKey } = await connected(h);
  h.machines.disconnect("box");
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}${MACHINES_PATH}`, { allowSynchronousEvents: false });
  cleanups.push(() => ws.terminate());
  await once(ws, "open");
  ws.send(JSON.stringify({ nonce: "b".repeat(32) }));
  const { nonce } = JSON.parse(String((await once(ws, "message"))[0]));
  const signature = signText(me, clientText(serverKey, "b".repeat(32), nonce));
  ws.send(JSON.stringify({ key: me.publicKey, signature, protocol: PROTOCOL - 1 }));
  expect(JSON.parse(String((await once(ws, "message"))[0]))).toEqual({ name: "box", update: true });
  const asked: string[] = [];
  const old = new Hono().use(async (c, next) => {
    asked.push(c.req.path);
    await next();
  });
  // As little as a client of long ago may say.
  old.get("/status", (c) => c.json({ platform: "old" }));
  void answer(ws, old.fetch, () => undefined);
  await vi.waitFor(() => expect(h.machines.list()[0]).toMatchObject({ platform: "old", needsUpdate: true }));
  expect(h.machines.list()[0]?.connected).toBe(false);
  await expect(h.machines.fetch("box", "/agents/claude")).rejects.toBeInstanceOf(DisconnectedError);
  expect(asked).toEqual(["/status"]);
  // Updated, it's used again.
  void serveOnce(h.url, me, serverKey, answers().fetch, () => undefined);
  await vi.waitFor(() => expect(h.machines.list()[0]).toMatchObject({ connected: true }));
  expect(h.machines.list()[0]?.needsUpdate).toBeUndefined();
  // In place of the old one.
  await vi.waitFor(() => expect(ws.readyState).toBe(ws.CLOSED));
});

test("a client that's told it's too old does nothing for the server but say how it is", async () => {
  const [key, dir] = [identityOf(newKey()), temp()];
  const http = createServer();
  const wss = new WebSocketServer({ server: http, allowSynchronousEvents: false });
  cleanups.push(
    () => http.closeAllConnections(),
    () => http.close(),
  );
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const link = new Promise<Link>((resolve, reject) => {
    wss.once("connection", (ws) => {
      acceptClient(ws, key, () => ({ name: "box", update: true })).then(() => resolve(Link.over(ws)), reject);
    });
  });
  const url = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  const mine = { serverKey: key.publicKey, key: newKey(), name: "box" };
  saveClientConfig(dir, { server: url, ...mine, folders: ["/"], terminals: true });
  const states: unknown[] = [];
  const stop = new AbortController();
  const running = run(dir, { log: () => undefined, onState: (...state) => states.push(state), signal: stop.signal });
  const server = await link;
  expect((await server.fetch("/status")).status).toBe(200);
  for (const path of ["/agents/claude?run=x", "/terminals", "/work/x", "//status", "/status/../agents/claude"])
    expect((await server.fetch(path, { method: "POST" })).status, path).toBe(503);
  expect(states).toEqual([[false, expect.stringContaining("meatspace-client update")]]);
  stop.abort();
  await running;
});

test("a web page can't open the connection, and rubbish on it is dropped", async () => {
  const h = await host();
  const page = new WebSocket(`ws://127.0.0.1:${h.port}${MACHINES_PATH}`, { origin: "https://evil.example" });
  await expect(once(page, "open")).rejects.toThrow("403");
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}${MACHINES_PATH}`);
  await once(ws, "open");
  ws.send("not json");
  await once(ws, "close");
});

test("the client comes back by itself after the server restarts, and stops when it was removed", async () => {
  const first = await host();
  const dir = temp();
  const paired = await pair(first.url, first.machines.newCode("box").code);
  saveClientConfig(dir, { server: first.url, ...paired, folders: ["/"], terminals: true });
  const states: boolean[] = [];
  const running = run(dir, { log: () => undefined, onState: (up) => states.push(up) });
  await vi.waitFor(() => expect(first.machines.list()[0]?.connected).toBe(true));
  await vi.waitFor(() => expect(states).toEqual([true]));
  first.stop();
  const again = await host({ dir: first.dir, port: first.port });
  await vi.waitFor(() => expect(again.machines.list()[0]).toMatchObject({ connected: true, folders: ["/"] }), 10_000);
  again.machines.remove("box");
  await running;
  expect(states.at(-1)).toBe(false);
}, 20_000);

test("a setting only a newer client knows is kept, and a config that can't be used is said to be", () => {
  const dir = temp();
  const config = {
    server: "https://m.example",
    serverKey: "s",
    key: "k",
    name: "box",
    folders: ["/"],
    terminals: true,
  };
  writeFileSync(configFile(dir), JSON.stringify({ ...config, noNetwork: true }));
  saveClientConfig(dir, { ...(loadClientConfig(dir) as ClientConfig), terminals: false });
  expect(JSON.parse(readFileSync(configFile(dir), "utf8"))).toMatchObject({ noNetwork: true, terminals: false });
  writeFileSync(configFile(dir), JSON.stringify({ ...config, loosestMode: "yolo" }));
  expect(() => loadClientConfig(dir)).toThrow("can't be used");
});

test("a machine's Codex is known until its client says there's none", async () => {
  const h = await host();
  const codex = { askProfile: "meatspace_ask_0123456789abcdef", skills: [] };
  await connected(
    h,
    "box",
    answers().get("/codex", (c) => c.json(codex)),
  );
  await vi.waitFor(() => expect(h.machines.codex("box")).toEqual(codex));
  let asked = false;
  const cut = answers().get("/codex", () => {
    asked = true;
    return new Promise<Response>(() => undefined);
  });
  const { ended } = await connected(h, "box", cut);
  await vi.waitFor(() => expect(asked).toBe(true));
  h.machines.disconnect("box");
  await ended;
  expect(h.machines.codex("box")).toEqual(codex);
  await connected(h);
  await vi.waitFor(() => expect(h.machines.codex("box")).toBeUndefined());
});

test("only https, but for a server on the same machine", () => {
  expect(connectUrl("https://m.example/x?y")).toBe("wss://m.example/machines/connect");
  expect(connectUrl("http://localhost:8095")).toBe("ws://localhost:8095/machines/connect");
  for (const bad of ["http://m.example", "http://10.0.0.1:8095", "ftp://localhost"])
    expect(() => connectUrl(bad)).toThrow("https");
});

test("keys are their owner's to read, and what's kept of a machine has no secret in it", async () => {
  const h = await host();
  const { key, serverKey } = await connected(h);
  const dir = temp();
  saveClientConfig(dir, { server: h.url, serverKey, key, name: "box", folders: ["/"], terminals: true });
  for (const file of [join(h.dir, "machines-key.pem"), join(h.dir, "machines.json"), configFile(dir)])
    expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(h.dir, "machines.json"), "utf8")).not.toContain("PRIVATE");
});

test("a server that says nothing, or isn't Meatspace, is given up on", async () => {
  const wss = new WebSocketServer({ port: 0 });
  cleanups.push(() => wss.close());
  await once(wss, "listening");
  wss.on("connection", (ws) => ws.on("message", () => ws.send("hello")));
  const ws = new WebSocket(`ws://127.0.0.1:${(wss.address() as { port: number }).port}`);
  await once(ws, "open");
  await expect(greetServer(ws, identityOf(newKey()), { key: "x" })).rejects.toThrow("doesn't speak");
  ws.terminate();
});

test("cutting connections off in the middle of a lot of traffic harms nothing", async () => {
  const h = await host();
  for (let i = 0; i < 15; i++) {
    const { ended } = await connected(h, `box-${i}`);
    const body = () => new Uint8Array(400_000);
    const echoes = Array.from({ length: 8 }, () =>
      h.machines.fetch(`box-${i}`, "/echo", { method: "POST", body: body() }).then((r) => r.arrayBuffer()),
    );
    const settled = Promise.allSettled(echoes);
    await new Promise((r) => setTimeout(r, i));
    h.machines.disconnect(`box-${i}`);
    await settled;
    await ended;
  }
}, 30_000);

test("an answer that's cut off fails, rather than looking whole", async () => {
  const h = await host();
  await connected(h);
  const stop = new AbortController();
  const given = await h.machines.fetch("box", "/slow", { signal: stop.signal });
  const cut = await h.machines.fetch("box", "/slow");
  const read = [given, cut].map((r) => expect(r.arrayBuffer()).rejects.toThrow());
  stop.abort();
  h.machines.disconnect("box");
  await Promise.all(read);
});

test("a new pairing cuts the old client off before the new one connects", async () => {
  const h = await host();
  const { ended } = await connected(h);
  await pair(h.url, h.machines.newCode("box").code);
  await ended;
  expect(h.machines.list()).toMatchObject([{ paired: true, connected: false }]);
});

test("unpairing or changing what's allowed takes effect in the running client", async () => {
  const h = await host();
  const dir = temp();
  const paired = await pair(h.url, h.machines.newCode("box").code);
  const config = { server: h.url, ...paired, folders: ["/"], terminals: true };
  saveClientConfig(dir, config);
  const running = run(dir, { log: () => undefined });
  await vi.waitFor(() => expect(h.machines.list()[0]).toMatchObject({ connected: true, terminals: true }));
  saveClientConfig(dir, { ...config, terminals: false });
  await vi.waitFor(() => expect(h.machines.list()[0]).toMatchObject({ connected: true, terminals: false }), 5000);
  forgetServer(dir);
  await running;
  await vi.waitFor(() => expect(h.machines.list()[0]?.connected).toBe(false));
}, 15_000);

test("a path that only looks like the client's is refused, not left open", async () => {
  const { port } = await host();
  const socket = netConnect(port, "127.0.0.1");
  socket.write(
    `GET /x/../machines/connect HTTP/1.1\r\nHost: x\r\nOrigin: http://x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
  );
  expect(String((await once(socket, "data"))[0])).toContain("403");
  socket.destroy();
});

test("idle connections can't keep a machine out", async () => {
  const h = await host();
  const { code } = h.machines.newCode("box");
  const idle = Array.from({ length: 120 }, () => new WebSocket(`ws://127.0.0.1:${h.port}${MACHINES_PATH}`));
  for (const ws of idle) ws.on("error", () => undefined);
  await vi.waitFor(() => expect(idle.filter((ws) => ws.readyState === ws.OPEN).length).toBeGreaterThan(90));
  expect((await pair(h.url, code)).name).toBe("box");
  for (const ws of idle) ws.terminate();
});

test("a client whose status never ends is cut off", async () => {
  const h = await host();
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const endless = new Hono().get(
    "/status",
    () => new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(10_000)) })),
  );
  const { serverKey, key } = await pair(h.url, h.machines.newCode("box").code);
  await serveOnce(h.url, identityOf(key), serverKey, endless.fetch, () => undefined);
  expect(h.machines.list()).toMatchObject([{ connected: false }]);
  expect(String(log.mock.calls[0]?.[1])).toContain("too long");
  log.mockRestore();
});

test("a server can't use a client's proof on another server that knows the same client", async () => {
  const h = await host();
  const { me, serverKey } = await connected(h);
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}${MACHINES_PATH}`, { allowSynchronousEvents: false });
  await once(ws, "open");
  ws.send(JSON.stringify({ nonce: "c".repeat(32) }));
  const { nonce } = JSON.parse(String((await once(ws, "message"))[0]));
  const otherServer = identityOf(newKey()).publicKey;
  expect(otherServer).not.toBe(serverKey);
  const signature = signText(me, clientText(otherServer, "c".repeat(32), nonce));
  ws.send(JSON.stringify({ key: me.publicKey, signature, protocol: PROTOCOL }));
  expect(JSON.parse(String((await once(ws, "message"))[0]))).toEqual({ refused: "signature" });
});

test("a key has one spelling", () => {
  const me = identityOf(newKey());
  const signature = signText(me, "x");
  expect(verifyText(me.publicKey, "x", signature)).toBe(true);
  for (const other of [`${me.publicKey}=`, `${me.publicKey}!!`]) expect(verifyText(other, "x", signature)).toBe(false);
});

test("a running client goes on with a new pairing", async () => {
  const h = await host();
  const dir = temp();
  const again = async () => {
    const paired = await pair(h.url, h.machines.newCode("box").code);
    saveClientConfig(dir, { server: h.url, ...paired, folders: ["/"], terminals: true });
  };
  await again();
  const stop = new AbortController();
  const running = run(dir, { log: () => undefined, signal: stop.signal });
  await vi.waitFor(() => expect(h.machines.list()[0]?.connected).toBe(true));
  await again();
  await vi.waitFor(() => expect(h.machines.list()[0]?.connected).toBe(true), 8000);
  stop.abort();
  await running;
}, 15_000);

/** Makes what's kept of the machines impossible to write. */
function unwritable(dir: string) {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  chmodSync(dir, 0o500);
  const undo = () => chmodSync(dir, 0o700);
  cleanups.push(undo, () => log.mockRestore());
  return { undo, log };
}

test("a pairing that can't be kept leaves the old one, says so, and the code still works", async () => {
  const h = await host();
  await connected(h);
  const { code } = h.machines.newCode("box");
  const { undo, log } = unwritable(h.dir);
  await expect(pair(h.url, code)).rejects.toThrow();
  expect(log).toHaveBeenCalledWith("a machine couldn't be let in:", expect.anything());
  expect((await h.machines.fetch("box", "/status")).ok).toBe(true);
  undo();
  expect((await pair(h.url, code)).name).toBe("box");
});

test("removing a machine ends its connection even if that can't be kept, and can be tried again", async () => {
  const h = await host();
  const { ended } = await connected(h);
  const { undo } = unwritable(h.dir);
  expect(() => h.machines.remove("box")).toThrow();
  await ended;
  await expect(h.machines.fetch("box", "/status")).rejects.toBeInstanceOf(DisconnectedError);
  undo();
  h.machines.remove("box");
  expect(h.machines.list()).toEqual([]);
});

test("a config that can't be read changes nothing in the running client", async () => {
  const h = await host();
  const dir = temp();
  const paired = await pair(h.url, h.machines.newCode("box").code);
  const config = { server: h.url, ...paired, folders: ["/"], terminals: true };
  saveClientConfig(dir, config);
  const log = vi.fn();
  const stop = new AbortController();
  const running = run(dir, { log, signal: stop.signal });
  await vi.waitFor(() => expect(h.machines.list()[0]).toMatchObject({ connected: true, terminals: true }));
  writeFileSync(configFile(dir), "{ typo");
  await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining("can't be used")), 5000);
  expect(h.machines.list()[0]?.connected).toBe(true);
  saveClientConfig(dir, { ...config, terminals: false });
  await vi.waitFor(() => expect(h.machines.list()[0]).toMatchObject({ connected: true, terminals: false }), 5000);
  stop.abort();
  await running;
}, 15_000);

test("the client stops at once, also while a server keeps it waiting", async () => {
  const silent = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  cleanups.push(() => silent.close());
  await once(silent, "listening");
  const { port } = silent.address() as { port: number };
  const stop = new AbortController();
  const serving = serveOnce(
    `http://127.0.0.1:${port}`,
    identityOf(newKey()),
    "x",
    answers().fetch,
    () => undefined,
    stop.signal,
  );
  await once(silent, "connection");
  stop.abort();
  await expect(serving).rejects.toThrow("closed");
});

test("a big body leaves room for other requests", async () => {
  const h = await host();
  await connected(h);
  const big = h.machines.fetch("box", "/echo", { method: "POST", body: new Uint8Array(20_000_000) });
  expect((await h.machines.fetch("box", "/status")).ok).toBe(true);
  expect((await (await big).arrayBuffer()).byteLength).toBe(20_000_000);
}, 20_000);

test("only one client at a time runs with a pairing, and one that was killed leaves nothing in the way", async () => {
  const h = await host();
  const dir = temp();
  const paired = await pair(h.url, h.machines.newCode("box").code);
  saveClientConfig(dir, { server: h.url, ...paired, folders: ["/"], terminals: true });
  writeFileSync(join(dir, "running.sock"), "");
  const stop = new AbortController();
  const running = run(dir, { log: () => undefined, signal: stop.signal });
  await vi.waitFor(() => expect(h.machines.list()[0]?.connected).toBe(true));
  await expect(run(dir)).rejects.toThrow("already running");
  stop.abort();
  await running;
  expect(await isRunning(dir)).toBe(false);
});

test("a machine with another release of the client than the server's can be updated", async () => {
  const h = await host({ release: 2 });
  const updateAvailable = () => h.machines.list().map((m) => m.updateAvailable);
  const withRelease = (release: number) => new Hono().get("/status", (c) => c.json({ ...status, release }));
  await connected(h, "box", withRelease(1));
  expect(updateAvailable()).toEqual([true]);
  await connected(h, "box", withRelease(2));
  await vi.waitFor(() => expect(updateAvailable()).toEqual([undefined]));
});
