import { mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import { SOCKET } from "../agents/holder/places";
import { RemoteHolder } from "../agents/holder/remote";
import { saveClientConfig } from "../client/config";
import { holderOn, machine, type Server, startServer, waitFor } from "./testing/sessions";

// A machine whose agents run in a process of their own: they go on while the server, the client or both are replaced.

vi.setConfig({ testTimeout: 40_000 });

const SLOWLY = Array.from({ length: 20 }, (_, i) => `${i} `).join("");

async function setUp() {
  const server = await startServer();
  const box = machine(server);
  const holder = await holderOn(box);
  const start = () => box.start({ folder: holder.folder });
  const end = start();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  return { server, box, holder, start, end, id };
}
const isIdle = (server: Server, id: string) => waitFor(() => expect(server.agents.get(id)?.state).toBe("idle"));
const said = (server: Server, id: string) =>
  server.activity.events(id).flatMap((e) => (e.type === "message" && e.role === "agent" ? [e.text] : []));
const cutOffs = (server: Server) => server.events.filter((e) => e.type === "cut_off");
const count = (server: Server, id: string, type: string) =>
  server.activity.events(id).filter((e) => e.type === type).length;

test("a turn goes on over a restart of the server, and is there once and whole", async () => {
  const { server: first, id } = await setUp();
  await first.chat(id, "hello");
  await first.agents.prompt(id, "slowly");
  await waitFor(() => expect(first.agents.lastMessage(id)).toContain("3 "));
  await first.stop();
  const next = await startServer(first.dir);
  // Before the machine is connected it's as the log has it.
  expect(next.agents.get(id)).toMatchObject({ state: "running", offline: true });
  // It would be shown, and the agent that goes on would never get it.
  await expect(next.agents.setModel(id, "sonnet")).rejects.toThrow("isn't connected");
  await next.up();
  await isIdle(next, id);
  expect(said(next, id)).toEqual(["echo: hello", SLOWLY]);
  expect(count(next, id, "turn_end")).toBe(2);
  expect(count(next, id, "session_ready")).toBe(1);
  expect(cutOffs(next)).toEqual([]);
  await next.chat(id, "after");
  expect(count(next, id, "session_ready")).toBe(1);
});

test("a turn that ended while no server ran is ended by the next one, and what was asked can still be answered", async () => {
  const { server: first, box, id } = await setUp();
  const { id: asking } = await first.agents.create(box.work, { host: "box" });
  await first.agents.prompt(id, "slowly");
  await first.agents.prompt(asking, "tool");
  const request = () => first.activity.events(asking).find((e) => e.type === "permission_request");
  await waitFor(() => expect(request()).toBeDefined());
  await first.stop();
  await new Promise((r) => setTimeout(r, 1500));
  const next = await startServer(first.dir);
  await next.up();
  await isIdle(next, id);
  expect(said(next, id)).toEqual([SLOWLY]);
  expect(next.agents.get(asking)?.state).toBe("running");
  next.agents.answerPermission(asking, (request() as { requestId: string }).requestId, "allow");
  await isIdle(next, asking);
  expect(said(next, asking)).toEqual(["permission: allow"]);
  expect(cutOffs(next)).toEqual([]);
});

test("a machine that connects while the server still starts is taken over only once it goes on", async () => {
  const { server: first, id } = await setUp();
  await first.agents.prompt(id, "slowly");
  await first.stop();
  const next = await startServer(first.dir, undefined, async ({ agents, machines }) => {
    await waitFor(() => expect(machines.connected("box")).toBe(true));
    // Its turn ends meanwhile, which nobody would hear yet.
    await new Promise((r) => setTimeout(r, 1500));
    expect(agents.left()).toEqual([id]);
    expect(agents.get(id)).toMatchObject({ state: "running", offline: true });
  });
  await isIdle(next, id);
  expect(said(next, id)).toEqual([SLOWLY]);
  expect(next.events).toContainEqual({ type: "went_on", id });
  expect(next.events.filter((e) => e.type === "turn_end")).toHaveLength(1);
  expect(cutOffs(next)).toEqual([]);
});

test("a turn goes on over a restart of the client, which the session doesn't notice", async () => {
  const { server, start, end, id } = await setUp();
  await server.agents.prompt(id, "slowly");
  await waitFor(() => expect(server.agents.lastMessage(id)).toContain("3 "));
  await end();
  await waitFor(() => expect(server.machines.connected("box")).toBe(false));
  expect(server.agents.get(id)).toMatchObject({ state: "running", offline: true });
  start();
  await server.back();
  await isIdle(server, id);
  expect(said(server, id)).toEqual([SLOWLY]);
  expect(cutOffs(server)).toEqual([]);
  await server.chat(id, "after");
  expect(count(server, id, "session_ready")).toBe(1);
});

test("both restarting at once, and the connection dropping again and again, lose nothing and say nothing twice", async () => {
  const { server: first, start, end, id } = await setUp();
  await first.agents.prompt(id, "slowly");
  await waitFor(() => expect(first.agents.lastMessage(id)).toContain("1 "));
  await Promise.all([first.stop(), end()]);
  start();
  const next = await startServer(first.dir);
  await next.up();
  for (let i = 0; i < 4; i++) {
    next.machines.disconnect("box");
    await next.back();
  }
  await isIdle(next, id);
  expect(said(next, id)).toEqual([SLOWLY]);
  for (let i = 0; i < 10; i++) {
    await next.agents.prompt(id, `n${i}`);
    await new Promise((r) => setTimeout(r, i));
    next.machines.disconnect("box");
    await next.back();
    await isIdle(next, id);
    expect(next.agents.lastMessage(id)).toBe(`echo: n${i}`);
  }
  expect(said(next, id)).toHaveLength(11);
  expect(count(next, id, "prompt")).toBe(11);
  expect(count(next, id, "turn_end")).toBe(11);
});

test("a restart waits for an agent on a machine only if it ends with the server", async () => {
  const { server, box, end, id } = await setUp();
  await server.agents.prompt(id, "wait");
  const { id: here } = await server.agents.create(server.dir);
  await server.agents.prompt(here, "wait");
  const waitsFor = (kept: string[]) => server.agents.atWork((host) => kept.includes(host)).map((w) => w.id);
  // Meatspace's own machine has no process of its own for them here.
  expect(waitsFor(["box", "local"])).toEqual([here]);
  expect(waitsFor(["local"]).sort()).toEqual([id, here].sort());
  await end();
  box.startOld();
  await server.back();
  await server.agents.prompt(id, "wait");
  expect(waitsFor(["box", "local"]).sort()).toEqual([id, here].sort());
});

test("when what runs the agents ends, its sessions are cut off, and the next prompt loads them again", async () => {
  const { server, holder, id } = await setUp();
  await server.agents.prompt(id, "wait");
  await holder.restart();
  await waitFor(() => expect(cutOffs(server)).toEqual([{ type: "cut_off", id }]));
  await isIdle(server, id);
  await server.up();
  await server.chat(id, "back");
});

test("sessions whose agents ended while no server ran are cut off once their machine is connected", async () => {
  const { server: first, holder, id } = await setUp();
  await first.agents.prompt(id, "wait");
  await first.stop();
  await holder.restart();
  const next = await startServer(first.dir);
  expect(next.agents.get(id)).toMatchObject({ state: "running", offline: true });
  await waitFor(() => expect(cutOffs(next)).toEqual([{ type: "cut_off", id, fromLastRun: true }]));
  await isIdle(next, id);
  await next.chat(id, "back");
});

test("a client from before goes back to running the agents itself, and one from after to not doing so", async () => {
  const { server: first, box, start, end, id } = await setUp();
  await first.chat(id, "apart");
  await Promise.all([first.stop(), end()]);
  const endOld = box.startOld();
  const next = await startServer(first.dir);
  await waitFor(() => expect(cutOffs(next)).toEqual([{ type: "cut_off", id, fromLastRun: true }]));
  await next.up();
  await next.chat(id, "by the client");
  await next.agents.prompt(id, "wait");
  // The new client: the old one's agents end with it, once.
  await endOld();
  start();
  await waitFor(() => expect(cutOffs(next)).toHaveLength(2));
  await next.up();
  await next.chat(id, "apart again");
  // And without a restart of the server the other way round.
  await next.agents.prompt(id, "slowly");
  await isIdle(next, id);
  expect(next.machines.holdsAgents("box")).toBe(true);
});

test("a machine whose agents are only reached some time after it connected has them again, and says why not until then", async () => {
  const { server: first, box, holder, end, id } = await setUp();
  await first.agents.prompt(id, "slowly");
  await Promise.all([first.stop(), end()]);
  const [socket, away] = [join(holder.folder, SOCKET), join(holder.folder, "away")];
  renameSync(socket, away);
  const next = await startServer(first.dir);
  await next.agents.checkHosts(["box"]);
  expect(next.agents.hostInfo()[1]).toMatchObject({ connected: false, error: expect.stringContaining("connected") });
  box.start({ folder: holder.folder, tryForMs: 200 });
  await waitFor(() => expect(next.agents.hostInfo()[1]?.error).toContain("what runs the agents doesn't answer"));
  renameSync(away, socket);
  await next.agents.checkHosts(["box"]);
  expect(next.agents.hostInfo()[1]).toMatchObject({ connected: true });
  expect(next.events).toContainEqual({ type: "host_up", host: "box" });
  await isIdle(next, id);
  expect(next.agents.get(id)?.offline).toBeFalsy();
  expect(said(next, id)).toEqual([SLOWLY]);
  expect(cutOffs(next)).toEqual([]);
});

test("a client that makes way for one from before ends its agents, in a turn or not, so none works twice", async () => {
  const { server, box, holder, end, id } = await setUp();
  await end();
  const next = join(box.config, "main.js");
  writeFileSync(next, "");
  const running = async () => {
    const attached = await new RemoteHolder(holder.folder).attach(
      () => undefined,
      () => undefined,
    );
    attached.detach();
    return attached.snapshot.sessions.flatMap((s) => s.running);
  };
  const endAgain = box.start({ folder: holder.folder, next });
  await server.back();
  // It asks, and nobody answers.
  await server.agents.prompt(id, "tool");
  await waitFor(() => expect(count(server, id, "permission_request")).toBe(1));
  await endAgain();
  expect(await running()).toHaveLength(1);
  const endLast = box.start({ folder: holder.folder, next });
  await server.back();
  rmSync(next);
  await endLast();
  expect(await running()).toEqual([]);
  box.startOld();
  await waitFor(() => expect(cutOffs(server)).toHaveLength(1));
  await server.up();
  await server.chat(id, "by the client");
});

test("a server from before is told that the client is newer, and what ran there ends", async () => {
  const { server, id } = await setUp();
  await server.chat(id, "apart");
  // As one from before, that doesn't know what the client says of it.
  vi.spyOn(server.machines, "holdsAgents").mockReturnValue(false);
  server.machines.disconnect("box");
  await waitFor(() => expect(cutOffs(server)).toHaveLength(1));
  await waitFor(() => expect(server.agents.hostInfo()[1]?.error).toContain("client is newer than Meatspace"));
  await expect(server.agents.prompt(id, "there?")).rejects.toThrow("client is newer than Meatspace");
  // Meatspace is updated.
  vi.mocked(server.machines.holdsAgents).mockRestore();
  server.machines.disconnect("box");
  await server.back();
  await server.chat(id, "there?");
});

test("a changed limit or another owner ends the agents, while the client runs and when it wasn't", async () => {
  const { server, box, start, end, id } = await setUp();
  await server.agents.prompt(id, "wait");
  const config = { folders: [box.work], terminals: false };
  saveClientConfig(box.config, { ...config, loosestMode: "auto" });
  await waitFor(() => expect(cutOffs(server)).toHaveLength(1));
  await server.up();
  await server.chat(id, "within it");
  await server.agents.prompt(id, "wait");
  await end();
  saveClientConfig(box.config, { ...config, loosestMode: "default" });
  start();
  await waitFor(() => expect(cutOffs(server)).toHaveLength(2));
  await server.up();
  await server.chat(id, "within that");
  expect(server.agents.get(id)?.modes?.currentModeId).toBe("default");
});

test("a new version of what runs the agents waits until none is at anything, then they go on in it", async () => {
  const server = await startServer();
  const box = machine(server);
  // As installs leave them: a folder for each version, and a link to the one that starts next.
  const install = (version: string) => {
    mkdirSync(join(box.config, version, "agents"), { recursive: true });
    writeFileSync(join(box.config, version, "agents", "version"), version);
    writeFileSync(join(box.config, version, "agents", "main.js"), "");
    rmSync(join(box.config, "current"), { force: true });
    symlinkSync(join(box.config, version), join(box.config, "current"));
  };
  install("one");
  const packages = () => pathToFileURL(join(realpathSync(join(box.config, "current")), "agents", "main.js")).href;
  const holder = await holderOn(box, packages);
  const start = () => box.start({ folder: holder.folder, next: join(box.config, "current", "agents", "main.js") });
  const end = start();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  await server.chat(id, "hello");
  const waits = () => server.agents.updateOf("box")?.since();
  expect(waits()).toBeUndefined();
  await end();
  install("two");
  start();
  await server.back();
  expect(waits()).toBeGreaterThan(0);
  const renew = () =>
    server.agents.renewHolder("box", waits() ?? 0, async (pid) => server.agents.updateOf("box")?.end(pid));
  await server.agents.prompt(id, "slowly");
  expect(renew()).toBeUndefined();
  await isIdle(server, id);
  await waitFor(() => expect(renew()?.lost).toEqual([]));
  await waitFor(() => expect(waits()).toBeUndefined());
  await server.up();
  expect(cutOffs(server)).toEqual([]);
  await server.chat(id, "after");
  expect(said(server, id)).toEqual(["echo: hello", SLOWLY, "echo: after"]);
});

test("removing the machine stops what ran there for it, and leaves nobody waiting", async () => {
  const { server, box, id } = await setUp();
  await server.agents.end(id);
  server.admin.remove("box");
  expect(server.agents.hostNames()).not.toContain("box");
  // Added again, it's as new.
  server.admin.save("box", { client: true, prefix: box.prefix });
  await server.up();
  const again = await server.agents.create(box.work, { host: "box" });
  await server.chat(again.id, "hello");
});
