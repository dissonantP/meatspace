import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";
import { configFile, forget, loadClientConfig, ownerOf, saveClientConfig } from "../client/config";
import { run } from "../client/run";
import { isRunning, listen } from "../client/socket";
import { shellThere } from "./dial";
import { type ClientHello, hearHost, PROTOCOL, sayClient } from "./hello";
import { answer, DisconnectedError } from "./link";
import { Machines } from "./machines";
import { fakeBox } from "./testing/box";
import { machineWork } from "./work";

vi.setConfig({ testTimeout: 30_000 });
const waitFor = <T>(check: () => T) => vi.waitFor(check, { timeout: 12_000, interval: 20 });
const temp = () => mkdtempSync(join(tmpdir(), "machines-"));
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function host({ dir = temp(), release }: { dir?: string; release?: number } = {}) {
  const machines = new Machines(dir, release);
  cleanups.push(() => machines.close());
  const box = () => machines.list().find((m) => m.name === "box");
  const up = () => waitFor(() => expect(box()?.connected).toBe(true));
  return { machines, dir, box, up };
}

const status = { release: 1, platform: "test", folders: ["/work"], terminals: false, loosestMode: "auto" };
const answers = () =>
  new Hono()
    .get("/status", (c) => c.json(status))
    .post("/echo", (c) => new Response(c.req.raw.body, { headers: { "x-type": c.req.header("content-type") ?? "" } }))
    .get("/slow", () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(10)) })))
    .get("/never", () => new Promise<Response>(() => undefined))
    .get("/missing", (c) => c.body(null, 204));

/** A machine whose client answers with `app`, and says `hello`. */
async function machine(app: Pick<Hono, "fetch"> = answers(), hello: ClientHello = { protocol: PROTOCOL }) {
  const box = fakeBox();
  const heard: unknown[] = [];
  const close = await listen(box.dir, async (socket) => {
    socket.on("error", () => undefined);
    sayClient(socket, hello);
    const said = await hearHost(socket, 10_000).catch(() => undefined);
    if (!said) return socket.destroy();
    heard.push(said);
    await answer(socket, app.fetch as never);
  });
  cleanups.push(close);
  return { ...box, heard };
}

/** One with the real client. */
function client(config = { folders: ["/"], terminals: true }) {
  const box = fakeBox();
  saveClientConfig(box.dir, config);
  const log = vi.fn();
  const start = () => {
    const stop = new AbortController();
    const running = run(box.dir, { log, signal: stop.signal });
    const end = async () => {
      stop.abort();
      await running;
    };
    cleanups.push(end);
    return end;
  };
  return { ...box, log, start, config };
}

/** Connected to a machine that answers with `app`. */
async function connected(app?: Pick<Hono, "fetch">) {
  const h = host();
  const box = await machine(app);
  h.machines.set("box", box.prefix);
  await h.up();
  return { ...h, box: box };
}

test("Meatspace connects to a machine through its prefix, whatever it prints first, and the machine answers", async () => {
  const { machines } = await connected();
  const { release: _, ...shown } = status;
  expect(machines.list()).toMatchObject([{ name: "box", connected: true, ...shown }]);
  const big = "x".repeat(3_000_000);
  const res = await machines.fetch("box", "/echo", {
    method: "POST",
    body: big,
    headers: { "content-type": "text/x" },
  });
  expect(res.headers.get("x-type")).toBe("text/x");
  expect((await res.text()).length).toBe(big.length);
  expect((await machines.fetch("box", "/missing")).status).toBe(204);
  expect((await machines.fetch("box", "/other")).status).toBe(404);
});

test("both bodies stream at the same time", async () => {
  const { machines } = await connected();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const res = await machines.fetch("box", "/echo", { method: "POST", body: readable });
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  for (const word of ["one", "two"]) {
    await writer.write(new TextEncoder().encode(word));
    expect(Buffer.from((await reader.read()).value as Uint8Array).toString()).toBe(word);
  }
  await writer.close();
  expect((await reader.read()).done).toBe(true);
});

test("a request can be given up, and one cut off by the connection fails, which then comes back by itself", async () => {
  const { machines, up } = await connected();
  const stop = new AbortController();
  const given = machines.fetch("box", "/never", { signal: stop.signal });
  stop.abort(new Error("enough"));
  await expect(given).rejects.toThrow("enough");
  const cut = expect(machines.fetch("box", "/never")).rejects.toBeInstanceOf(DisconnectedError);
  machines.disconnect("box");
  await cut;
  await expect(machines.fetch("box", "/status")).rejects.toBeInstanceOf(DisconnectedError);
  await up();
  expect((await machines.fetch("box", "/status")).ok).toBe(true);
});

test("an answer that's cut off fails, rather than looking whole", async () => {
  const { machines, box } = await connected();
  const stop = new AbortController();
  const given = await machines.fetch("box", "/slow", { signal: stop.signal });
  const cut = await machines.fetch("box", "/slow");
  const read = [given, cut].map((r) => expect(r.arrayBuffer()).rejects.toThrow());
  stop.abort();
  box.cut();
  await Promise.all(read);
});

test("cutting connections off in the middle of a lot of traffic harms nothing", async () => {
  const h = host();
  await Promise.all(
    Array.from({ length: 6 }, async (_, i) => {
      const name = `box-${i}`;
      h.machines.set(name, (await machine()).prefix);
      await waitFor(() => expect(h.machines.connected(name)).toBe(true));
      const echoes = Array.from({ length: 8 }, () =>
        h.machines.fetch(name, "/echo", { method: "POST", body: new Uint8Array(400_000) }).then((r) => r.arrayBuffer()),
      );
      const settled = Promise.allSettled(echoes);
      await new Promise((r) => setTimeout(r, i * 3));
      h.machines.disconnect(name);
      await settled;
    }),
  );
});

test("a big body leaves room for other requests", async () => {
  const { machines } = await connected();
  const big = machines.fetch("box", "/echo", { method: "POST", body: new Uint8Array(20_000_000) });
  expect((await machines.fetch("box", "/status")).ok).toBe(true);
  expect((await (await big).arrayBuffer()).byteLength).toBe(20_000_000);
});

test("why a machine can't be reached is said in its own last words", async () => {
  const h = host();
  const why = async (name: string, prefix: string[]) => {
    h.machines.set(name, prefix);
    await waitFor(() => expect(h.machines.error(name)).toBeDefined());
    expect(h.machines.connected(name)).toBe(false);
    return h.machines.error(name);
  };
  expect(await why("a", ["sh", "-c", "echo hm >&2; echo 'ssh: no route to box' >&2; exit 255"])).toBe(
    "ssh: no route to box",
  );
  expect(await why("b", ["env", `HOME=${temp()}`])).toBe("the Meatspace client isn't installed there");
  expect(await why("c", fakeBox().prefix)).toContain("the Meatspace client isn't running there");
  expect(await why("d", ["/nowhere/ssh"])).toContain("can't run /nowhere/ssh");
  expect(await why("e", ["sh", "-c", "yes"])).toContain("something else than Meatspace expects");
  // Something it started holds on to its output.
  expect(await why("f", ["sh", "-c", "echo 'no such box' >&2; sleep 20 >/dev/null & exit 255"])).toBe("no such box");
});

test("the machine that's reached over SSH gets nothing of this one, and has to be the one it was", () => {
  const weaker = ["-o", "StrictHostKeyChecking=no", "-o", "ForwardAgent=yes", "-R", "2000:localhost:22"];
  const command = shellThere(["/usr/bin/ssh", ...weaker, "box"]);
  expect(command.at(-1)).toBe("sh");
  const { stdout, error } = spawnSync(command[0], ["-G", ...command.slice(1)], { encoding: "utf8" });
  // What ssh itself makes of it, where there is one.
  if (!error)
    for (const line of ["stricthostkeychecking true", "forwardagent no", "forwardx11 no", "clearallforwardings yes"])
      expect(stdout.split("\n")).toContain(line);
  expect(shellThere(["sprite", "exec", "-s", "box"])).toEqual(["sprite", "exec", "-s", "box", "sh"]);
});

test("a client keeps to the first Meatspace that connects, until its owner lets another have it", async () => {
  const box = client();
  box.start();
  const [first, second] = [host(), host()];
  first.machines.set("box", box.prefix);
  await first.up();
  const id = ownerOf(box.dir);
  second.machines.set("box", box.prefix);
  await waitFor(() => expect(second.box()?.error).toContain("another Meatspace"));
  expect(ownerOf(box.dir)).toBe(id);
  forget(box.dir);
  // The first tries again at once, and isn't let back in.
  await waitFor(() => expect(first.box()?.connected).toBe(false));
  await first.machines.tryNow("box");
  expect(first.box()?.connected).toBe(false);
  expect(ownerOf(box.dir)).not.toBe(id);
  await second.machines.tryNow("box");
  await second.up();
  expect(ownerOf(box.dir)).not.toBe(id);
});

test("the same Meatspace is known after a restart, and takes the place of its own earlier connection", async () => {
  const box = client();
  box.start();
  const first = host();
  first.machines.set("box", box.prefix);
  await first.up();
  const again = host({ dir: first.dir });
  again.machines.set("box", box.prefix);
  await again.up();
  await waitFor(() => expect(first.box()?.connected).toBe(false));
});

test("only saying hello as another Meatspace doesn't get through either", async () => {
  const box = client();
  box.start();
  const h = host();
  h.machines.set("box", box.prefix);
  await h.up();
  const socket = netConnect(join(box.dir, "host.sock"));
  socket.write('exec whatever\nmeatspace-host {"id":"someone"}\nPRI * HTTP/2.0');
  await new Promise((resolve) => socket.resume().once("close", resolve));
  expect(box.log).toHaveBeenCalledWith(expect.stringContaining("a Meatspace was refused"));
  expect(h.box()?.connected).toBe(true);
});

test("a client from another version isn't used, and Admin says so", async () => {
  const h = host();
  const box = await machine(answers(), { protocol: PROTOCOL + 1, release: 9 });
  h.machines.set("box", box.prefix);
  await waitFor(() => expect(h.box()).toMatchObject({ connected: false, needs: "update" }));
  expect(box.heard).toEqual([]);
});

test("a machine with another release of the client than Meatspace's can be updated", async () => {
  const h = host({ release: 2 });
  for (const [release, updateAvailable] of [
    [1, true],
    [2, undefined],
  ] as const) {
    const box = await machine(new Hono().get("/status", (c) => c.json({ ...status, release })));
    h.machines.set("box", box.prefix);
    await waitFor(() => expect(h.box()?.connected).toBe(true));
    expect(h.box()?.updateAvailable).toBe(updateAvailable);
  }
});

test("a machine's Codex is known until its client says there's none", async () => {
  const codex = { askProfile: "meatspace_ask_0123456789abcdef", skills: [] };
  let has = true;
  const app = answers().get("/codex", (c) => (has ? c.json(codex) : c.json({ error: "none" }, 404)));
  const { machines, up } = await connected(app);
  await waitFor(() => expect(machines.codex("box")).toEqual(codex));
  has = false;
  machines.disconnect("box");
  expect(machines.codex("box")).toEqual(codex);
  await up();
  await waitFor(() => expect(machines.codex("box")).toBeUndefined());
});

test("a client whose status never ends is cut off", async () => {
  const h = host();
  const endless = new Hono().get(
    "/status",
    () => new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(10_000)) })),
  );
  h.machines.set("box", (await machine(endless)).prefix);
  await waitFor(() => expect(h.box()?.error).toContain("too long"));
  expect(h.box()?.connected).toBe(false);
});

test("a change to what's allowed takes effect in the running client, and one that can't be read changes nothing", async () => {
  const box = client();
  box.start();
  const h = host();
  h.machines.set("box", box.prefix);
  await waitFor(() => expect(h.box()).toMatchObject({ connected: true, terminals: true }));
  writeFileSync(configFile(box.dir), "{ typo");
  await waitFor(() => expect(box.log).toHaveBeenCalledWith(expect.stringContaining("can't be used")));
  expect(h.box()?.connected).toBe(true);
  saveClientConfig(box.dir, { ...box.config, terminals: false });
  await waitFor(() => expect(h.box()).toMatchObject({ connected: true, terminals: false }));
});

test("a setting only a newer client knows is kept", () => {
  const dir = temp();
  saveClientConfig(dir, { folders: ["/work"], terminals: true, newer: 1 } as never);
  expect(loadClientConfig(dir)).toMatchObject({ newer: 1, loosestMode: "auto" });
  writeFileSync(configFile(dir), JSON.stringify({ folders: [] }));
  expect(() => loadClientConfig(dir)).toThrow("can't be used");
});

test("only one client at a time runs with a folder, one that was killed leaves nothing in the way, and it's its owner's", async () => {
  const box = client();
  writeFileSync(join(box.dir, "host.sock"), "");
  chmodSync(box.dir, 0o755);
  const end = box.start();
  await waitFor(() => expect(statSync(join(box.dir, "host.sock")).isSocket()).toBe(true));
  await waitFor(() => expect(statSync(join(box.dir, "host.sock")).mode & 0o777).toBe(0o600));
  expect(statSync(box.dir).mode & 0o777).toBe(0o700);
  await expect(run(box.dir)).rejects.toThrow("already running");
  await end();
  expect(await isRunning(box.dir)).toBe(false);
});

test("a machine that's let go is forgotten, and isn't tried again", async () => {
  const { machines, box, dir } = await connected();
  expect(existsSync(join(dir, "machines.json"))).toBe(true);
  machines.set("box");
  expect(machines.list()).toEqual([]);
  expect(readFileSync(join(dir, "machines.json"), "utf8")).not.toContain("/work");
  await new Promise((r) => setTimeout(r, 1500));
  expect(box.heard).toHaveLength(1);
});

test("a machine's client says its load, and its programs when asked, itself among them", async () => {
  const c = client();
  c.start();
  const h = host();
  h.machines.set("box", c.prefix);
  await h.up();
  const work = machineWork(h.machines, "box");
  expect((await work.load?.(false))?.programs).toBeUndefined();
  const load = await work.load?.(true);
  expect(load?.memory.total).toBeGreaterThan(0);
  // The client runs in the test's own process.
  expect(load?.programs?.find((p) => p.kind === "server")?.id).toBe(`server:${process.pid}`);
});
