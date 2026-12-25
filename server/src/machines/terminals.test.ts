import { EventEmitter, once } from "node:events";
import { mkdtempSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { loadClientConfig, saveClientConfig } from "../client/config";
import { pair } from "../client/connect";
import { run } from "../client/run";
import { TerminalRequestError } from "../terminals/backend";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { Machines } from "./machines";
import { TerminalsEverywhere } from "./terminals";
import { machineWork } from "./work";

vi.setConfig({ testTimeout: 40_000 });
const waitFor = <T>(check: () => T) => vi.waitFor(check, { timeout: 12_000, interval: 20 });
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "machine-terminals-")));
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A server and the client of the machine `box`, over a real connection; the space `s` is on it, and `other` isn't. */
async function setup(hostOf = (id: string): string | undefined => ({ s: "box", other: "local" })[id]) {
  const machines = new Machines(temp());
  const http = createServer((_, res) => res.end());
  machines.listen(http);
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  cleanups.push(() => {
    http.close();
    http.closeAllConnections();
  });
  const url = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  const [dir, work] = [temp(), temp()];
  const paired = await pair(url, machines.newCode("box").code);
  saveClientConfig(dir, { server: url, ...paired, folders: [work], terminals: true });
  const stop = new AbortController();
  const running = run(dir, { log: () => undefined, signal: stop.signal, starters: () => ({}) });
  cleanups.push(async () => {
    stop.abort();
    await running;
  });
  const up = () => waitFor(() => expect(machines.connected("box")).toBe(true));
  await up();
  const terminals = new TerminalsEverywhere(new FakeTerminalBackend(), machines, hostOf);
  const set = (terminalsOn: boolean) => {
    const config = loadClientConfig(dir);
    if (config) saveClientConfig(dir, { ...config, terminals: terminalsOn });
  };
  return { machines, terminals, work, up, set, host: machineWork(machines, "box") };
}

function watch(terminals: TerminalsEverywhere, id: string) {
  const seen = { text: "", closed: undefined as { reason: string; ended: boolean } | undefined };
  const stream = terminals.attach(id, {
    onData: (bytes) => {
      seen.text += Buffer.from(bytes).toString();
    },
    onClose: (reason, ended) => {
      seen.closed = { reason, ended };
    },
  });
  return { seen, stream, type: (text: string) => stream.write(Buffer.from(text)) };
}

test("a shell on the machine: typed into, resized, renamed, left and come back to, and ended", async () => {
  const { terminals, work, host, machines, up } = await setup();
  const here = await terminals.spawn({ spaceId: "s", cwd: "/tmp" });
  const made = await terminals.spawn({ spaceId: "s", name: "Dev", ...(await host.shell(work)) });
  expect(made).toMatchObject({ spaceId: "s", name: "Dev", cwd: work, remote: true, foreground: "" });
  expect((await terminals.list()).map((t) => t.id)).toEqual([here.id, made.id]);
  const first = watch(terminals, made.id);
  first.type("exec sh\r");
  first.type("echo in''side; pwd\r");
  await waitFor(() => expect(first.seen.text).toContain("inside"));
  await waitFor(() => expect(first.seen.text).toContain(work));
  first.stream.resize(90, 30);
  first.stream.resize(101, 33);
  await waitFor(async () => expect(await terminals.get(made.id)).toMatchObject({ cols: 101, rows: 33 }));
  expect(await terminals.rename(made.id, "Tests")).toBe(true);
  expect((await terminals.get(made.id))?.name).toBe("Tests");
  // The connection goes, and the shell doesn't.
  machines.disconnect("box");
  await waitFor(() => expect(first.seen.closed?.ended).toBe(false));
  await up();
  const again = watch(terminals, made.id);
  await waitFor(() => expect(again.seen.text).toContain("inside"));
  again.type("exit\r");
  await waitFor(() => expect(again.seen.closed).toEqual({ reason: "the terminal ended", ended: true }));
  expect(await terminals.get(made.id)).toBeNull();
  const last = await terminals.spawn({ spaceId: "s", ...(await host.shell(work)) });
  expect(await terminals.kill(last.id)).toBe(true);
  await waitFor(async () => expect(await terminals.get(last.id)).toBeNull());
  expect(await terminals.kill(last.id)).toBe(false);
  const none = watch(terminals, last.id);
  await waitFor(() => expect(none.seen.closed?.ended).toBe(true));
});

test("only in the machine's folders, only in its own spaces, and not once they're turned off there", async () => {
  const { terminals, work, host, set, machines } = await setup();
  const there = () => machines.ask("box", "/terminals", z.array(z.unknown()));
  await expect(terminals.spawn({ spaceId: "s", ...(await host.shell("/")) })).rejects.toThrow("allowed folder");
  // Its space was deleted or moved, or the machine made it up: not shown, and ended there.
  for (const spaceId of ["other", "deleted"]) {
    const orphan = await terminals.spawn({ spaceId, ...(await host.shell(work)) });
    expect(await terminals.get(orphan.id)).toBeNull();
    await waitFor(async () => expect(await there()).toEqual([]));
  }
  const made = await terminals.spawn({ spaceId: "s", ...(await host.shell(work)) });
  const open = watch(terminals, made.id);
  await waitFor(() => expect(open.seen.text).not.toBe(""));
  set(false);
  await waitFor(() => expect(open.seen.closed).toBeDefined());
  await waitFor(async () =>
    expect(terminals.spawn({ spaceId: "s", ...(await host.shell(work)) })).rejects.toThrow(TerminalRequestError),
  );
  await expect(terminals.spawn({ spaceId: "s", ...host.login("claude") })).rejects.toThrow("turned off");
  expect(await terminals.get(made.id)).toBeNull();
  set(true);
  // Turned on again, what was open is gone.
  await vi.waitFor(async () => {
    const next = await terminals.spawn({ spaceId: "s", ...(await host.shell(work)) });
    expect((await terminals.list()).map((t) => t.id)).toEqual([next.id]);
  }, 12_000);
});

test("a machine that's slow to answer holds up only its own spaces' terminals", async () => {
  const machines = Object.assign(new EventEmitter(), {
    list: () => [{ name: "box", connected: true, terminals: true }],
    ask: () => new Promise(() => undefined),
  }) as unknown as Machines;
  const hosts: Record<string, string> = { s: "box", here: "local" };
  const terminals = new TerminalsEverywhere(new FakeTerminalBackend(), machines, (id) => hosts[id]);
  const made = await terminals.spawn({ spaceId: "here", cwd: "/tmp" });
  expect(await terminals.list("here")).toEqual([made]);
});

test("a terminal whose space was deleted while its machine was away is ended when it's back", async () => {
  const hosts: Record<string, string> = { s: "box" };
  const { terminals, work, host, machines, up } = await setup((id) => hosts[id]);
  await terminals.spawn({ spaceId: "s", ...(await host.shell(work)) });
  machines.disconnect("box");
  delete hosts.s;
  await up();
  await waitFor(async () => expect(await machines.ask("box", "/terminals", z.array(z.unknown()))).toEqual([]));
});
