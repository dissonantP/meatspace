import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { TerminalBackend } from "../terminals/backend";
import { TerminalsEverywhere } from "./terminals";
import { cleanups, holderOn, machine, type Server, startServer, temp, waitFor } from "./testing/sessions";
import { sleepingMachine } from "./testing/sleeper";

// A machine that may sleep: Meatspace lets it go when there's nothing to do there, and only work has it connect again.

vi.setConfig({ testTimeout: 40_000 });

const QUIET = { quietMs: 300, wakeMs: 8000 };

const noTerminals = { list: async () => [] } as unknown as TerminalBackend;

/** Longer than it takes to let an idle machine go. */
const aWhile = () => new Promise((r) => setTimeout(r, QUIET.quietMs * 4));

async function setUp({ maySleep = true, terminals = false } = {}) {
  const server = await startServer(temp(), undefined, undefined, QUIET);
  const box = machine(server, "bypassPermissions", terminals);
  server.admin.save("box", { client: true, prefix: box.prefix, ...(maySleep && { maySleep }) });
  const holder = await holderOn(box);
  box.start({ folder: holder.folder });
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  return { server, box, id };
}

const letGo = (server: Server) => waitFor(() => expect(server.machines.asleep("box")).toBe(true));
const isAsleep = async (server: Server) => {
  await aWhile();
  expect(server.machines.asleep("box")).toBe(true);
  expect(server.machines.connected("box")).toBe(false);
};
const staysUp = async (server: Server) => {
  await aWhile();
  expect(server.machines.connected("box")).toBe(true);
};

test("an idle one is let go, shows as asleep rather than offline, and looks at it don't wake it", async () => {
  const { server, id } = await setUp();
  await server.chat(id, "hello");
  await letGo(server);
  expect(server.agents.offline("box")).toBe(false);
  expect(server.agents.get(id)).toMatchObject({ state: "asleep" });
  expect(server.agents.get(id)?.offline).toBeUndefined();
  expect(server.machines.list()).toMatchObject([{ name: "box", connected: false, asleep: true }]);
  await server.agents.checkHosts(["box"]);
  server.agents.list();
  server.agents.hostInfo();
  await server.agents.view(id);
  await isAsleep(server);
});

test("a prompt wakes it, its agent goes on with its chat, and it's let go again", async () => {
  const { server, id } = await setUp();
  await server.chat(id, "hello");
  await letGo(server);
  await server.chat(id, "again");
  await letGo(server);
});

test("a new agent wakes it", async () => {
  const { server, box } = await setUp();
  await letGo(server);
  const { id } = await server.agents.create(box.work, { host: "box" });
  await server.chat(id, "new");
});

test("a turn, a question waiting and a wake under way keep it connected", async () => {
  const { server, id } = await setUp();
  await server.agents.prompt(id, "tool");
  await waitFor(() => expect(server.agents.get(id)?.waiting).toBeDefined());
  await staysUp(server);
});

test("one without the setting stays connected", async () => {
  const { server, id } = await setUp({ maySleep: false });
  await server.chat(id, "hello");
  await staysUp(server);
});

test("turning the setting off wakes it", async () => {
  const { server, box } = await setUp();
  await letGo(server);
  server.admin.save("box", { client: true, prefix: box.prefix });
  await waitFor(() => expect(server.machines.connected("box")).toBe(true));
  await staysUp(server);
});

test("one that doesn't answer when woken is offline", async () => {
  const { server, box, id } = await setUp();
  await letGo(server);
  box.unplug();
  await expect(server.agents.prompt(id, "hello")).rejects.toThrow();
  expect(server.machines.asleep("box")).toBe(false);
  await waitFor(() => expect(server.agents.offline("box")).toBe(true));
});

test("a planned wakeup of its agent's own keeps it connected", async () => {
  const { server, id } = await setUp();
  await server.agents.prompt(id, "wake me in 600");
  await waitFor(() => expect(server.agents.wakesAt(id)).toBeDefined());
  await staysUp(server);
});

test.runIf(process.platform === "linux")("one that freezes when let go is woken by connecting", async () => {
  const server = await startServer(temp(), undefined, undefined, QUIET);
  const box = await sleepingMachine();
  cleanups.push(box.stop);
  server.admin.save("box", { client: true, prefix: box.prefix, maySleep: true });
  // Its client can take seconds to start on a busy computer, and the wait between tries would then outlast ours.
  await waitFor(() => {
    void server.machines.tryNow("box");
    expect(server.machines.connected("box")).toBe(true);
  });
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  await server.chat(id, "hello");
  await letGo(server);
  box.freeze();
  await waitFor(() => expect(box.frozen()).toBe(true));
  await isAsleep(server);
  expect(box.frozen()).toBe(true);
  await server.chat(id, "are you there");
  expect(box.frozen()).toBe(false);
});

test("its sleep command runs once it's let go, and its wake command before it's connected to again", async () => {
  const { server, box, id } = await setUp();
  const ran = join(temp(), "ran");
  const note = (what: string) => ["sh", "-c", `echo ${what} >> ${ran}`];
  server.admin.save("box", {
    client: true,
    prefix: box.prefix,
    maySleep: true,
    wakeCommand: note("wake"),
    sleepCommand: note("sleep"),
  });
  await server.chat(id, "hello");
  await letGo(server);
  await waitFor(() => expect(readFileSync(ran, "utf8")).toBe("sleep\n"));
  await server.chat(id, "again");
  expect(readFileSync(ran, "utf8")).toBe("sleep\nwake\n");
});

test("a command that fails is shown on the machine with what it said, and it still wakes", async () => {
  const { server, box, id } = await setUp();
  server.admin.save("box", {
    client: true,
    prefix: box.prefix,
    maySleep: true,
    sleepCommand: ["sh", "-c", "echo 'no such box' >&2; exit 1"],
  });
  await letGo(server);
  await waitFor(() => expect(server.machines.list()[0]?.commandFailed).toEqual({ sleep: "no such box" }));
  await server.chat(id, "hello");
});

test("a restart of the server leaves a sleeping one asleep, and its agent goes on when prompted", async () => {
  const { server: first, id } = await setUp();
  await first.chat(id, "hello");
  await letGo(first);
  await first.stop();
  // Long enough that it couldn't have connected and been let go again by the time it's looked at.
  const next = await startServer(first.dir, undefined, undefined, { ...QUIET, quietMs: 60_000 });
  await aWhile();
  expect(next.machines.asleep("box")).toBe(true);
  expect(next.agents.get(id)).toMatchObject({ state: "asleep" });
  expect(next.agents.get(id)?.offline).toBeUndefined();
  await next.chat(id, "again");
});

test("one that allows terminals is let go when it has none, and stays while one is open", async () => {
  const { server, id } = await setUp({ terminals: true });
  const terminals = new TerminalsEverywhere(noTerminals, server.machines, () => "box");
  let open = true;
  const idle = server.machines.idle;
  server.machines.idle = async (name) => ((await terminals.anyOn(name)) || open ? undefined : idle?.(name));
  await server.agents.sleepNow(id);
  await staysUp(server);
  open = false;
  await letGo(server);
});
