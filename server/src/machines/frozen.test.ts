import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import http2 from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createWebSocketStream, WebSocket } from "ws";
import { clientDownloads } from "./downloads";
import { Machines } from "./machines";

// A client of long ago, written out by hand from what handshake.ts says never changes. Nothing here may follow a change
// in the server's code: if a test fails, it's the server that has to change back.

const b64 = (data: Buffer) => data.toString("base64url");

test("a client that was paired long ago still connects and says how it is", async () => {
  const machines = new Machines(mkdtempSync(join(tmpdir(), "frozen-")));
  const http = createServer().listen(0, "127.0.0.1");
  await once(http, "listening");
  machines.listen(http);
  const at = `ws://127.0.0.1:${(http.address() as { port: number }).port}/machines/connect`;

  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = b64(publicKey.export({ type: "spki", format: "der" }));
  const greet = async (protocol: number, code?: string) => {
    const ws = new WebSocket(at, { perMessageDeflate: false, allowSynchronousEvents: false });
    await once(ws, "open");
    const answer = async () => JSON.parse(String((await once(ws, "message"))[0]));
    const mine = b64(Buffer.alloc(24, 1));
    ws.send(JSON.stringify({ nonce: mine }));
    const server = await answer();
    const theirs = `meatspace server\n${mine}\n${server.nonce}`;
    const serverKey = { key: Buffer.from(server.key, "base64url"), type: "spki", format: "der" } as const;
    expect(verify(null, Buffer.from(theirs), serverKey, Buffer.from(server.signature, "base64url"))).toBe(true);
    const text = `meatspace client\n${server.key}\n${mine}\n${server.nonce}\n${code ?? ""}`;
    const signature = b64(sign(null, Buffer.from(text), privateKey));
    ws.send(JSON.stringify({ key, signature, protocol, ...(code && { code }) }));
    return { ws, server, verdict: await answer() };
  };

  const [secret, print] = machines.newCode("box").code.split(".");
  const paired = await greet(1, secret);
  expect(paired.verdict).toEqual({ name: "box" });
  expect(createHash("sha256").update(paired.server.key).digest("base64url")).toBe(print);
  paired.ws.close();

  // By now the server is of a protocol this client has never heard of, or the other way round.
  const { ws, verdict } = await greet(-1);
  expect(verdict).toEqual({ name: "box", update: true });
  const asked: string[] = [];
  const session = http2.performServerHandshake(createWebSocketStream(ws));
  session.on("stream", (stream, headers) => {
    asked.push(`${headers[":method"]} ${headers[":path"]}`);
    // Some fields as they are now, some in a shape that nobody has thought of yet.
    stream.respond({ ":status": 200, "content-type": "application/json" });
    stream.end(JSON.stringify({ platform: "linux", folders: { a: 1 }, loosestMode: "yolo", codex: 3, more: true }));
  });
  await vi.waitFor(() =>
    expect(machines.list()).toMatchObject([{ name: "box", needsUpdate: true, connected: false, platform: "linux" }]),
  );
  expect(asked).toEqual(["GET /status"]);
  expect(machines.list()[0]?.folders).toBeUndefined();
  machines.remove("box");
  http.close();
});

test("what a machine once said, and nobody understands any more, doesn't keep the server from starting", () => {
  const dir = mkdtempSync(join(tmpdir(), "frozen-"));
  const said = { key: "k", platform: 5, folders: "none", loosestMode: "yolo", codex: { skills: 1 } };
  writeFileSync(join(dir, "machines.json"), JSON.stringify({ box: said }));
  expect(new Machines(dir).list()).toEqual([{ name: "box", paired: true, connected: false }]);
});

test("a client gets its update as it always did", async () => {
  const folder = mkdtempSync(join(tmpdir(), "frozen-"));
  writeFileSync(join(folder, "release"), '{"release":4}');
  writeFileSync(join(folder, "install.sh"), "#!/bin/sh\n");
  expect(await (await clientDownloads(folder).request("/release")).json()).toEqual({ release: 4 });
  expect((await clientDownloads(folder).request("/install.sh")).status).toBe(200);
  const script = readFileSync(new URL("../../../deploy/client/install.sh", import.meta.url), "utf8");
  expect(script.startsWith("#!/bin/sh\n")).toBe(true);
  const order = ["SERVER=$" + "{1-}", "= --update ]", "= --get-only ]"].map((part) => script.indexOf(part));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order.every((at) => at > 0)).toBe(true);
});
