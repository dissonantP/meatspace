import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { LoosestMode } from "@meatspace/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import { HostAdmin } from "../agents/host-admin";
import type { RemoteHostSettings } from "../agents/hosts";
import { type AgentEvent, AgentManager, HostError } from "../agents/manager";
import { Registry } from "../agents/registry";
import { fakeAgentCommand } from "../agents/testing/fake";
import { ClaudeSession } from "../client/agent-rules";
import type { AgentStarters } from "../client/agents";
import { saveClientConfig } from "../client/config";
import { pair } from "../client/connect";
import { run } from "../client/run";
import { RoleStore } from "../roles/store";
import { loadSettings } from "../settings";
import { useMachines } from "./hosts";
import { Machines } from "./machines";

// A server and a client in one process, over a real connection, with the fake agent on the client.

vi.setConfig({ testTimeout: 40_000 });
const waitFor = <T>(check: () => T) => vi.waitFor(check, { timeout: 12_000, interval: 20 });
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "machine-sessions-")));
const cleanups: (() => unknown)[] = [];
beforeEach(() => vi.stubEnv("HOME", temp()));
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  vi.unstubAllEnvs();
});

async function startServer(dir = temp(), port = 0, ssh: () => Record<string, RemoteHostSettings> = () => ({})) {
  const activity = new ActivityLog(dir);
  const events: AgentEvent[] = [];
  const agents = new AgentManager({
    registry: new Registry(dir),
    roles: new RoleStore(join(dir, "claude", "agents"), dir),
    roots: [dir],
    command: fakeAgentCommand(dir),
    record: activity.record,
    history: (id) => activity.events(id),
    resumeAfterLimit: () => true,
  });
  agents.on((e) => void events.push(e));
  const machines = new Machines(dir);
  const apply = useMachines(machines, agents, { ssh });
  const http = createServer((_, res) => res.end());
  machines.listen(http);
  http.listen(port, "127.0.0.1");
  await once(http, "listening");
  const at = (http.address() as { port: number }).port;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    http.close();
    await agents.close();
    await machines.close();
    http.closeAllConnections();
  };
  cleanups.push(stop);
  const chat = async (id: string, text: string, reply = `echo: ${text}`) => {
    await agents.prompt(id, text);
    await waitFor(() => expect(agents.lastMessage(id)).toBe(reply));
    await waitFor(() => expect(agents.get(id)?.state).toBe("idle"));
  };
  const up = () => waitFor(() => expect(agents.hostInfo().find((h) => h.name === "box")?.connected).toBe(true));
  return { dir, agents, machines, events, apply, port: at, url: `http://127.0.0.1:${at}`, stop, chat, up };
}
type Server = Awaited<ReturnType<typeof startServer>>;

/** The other machine: its folder for work, its agent's transcripts, and its client. */
async function machine(server: Server, loosestMode: LoosestMode = "bypassPermissions") {
  const dirs = { config: temp(), work: temp(), agent: temp() };
  const paired = await pair(server.url, server.machines.newCode("box").code);
  saveClientConfig(dirs.config, { server: server.url, ...paired, folders: [dirs.work], terminals: false, loosestMode });
  const starters = (): AgentStarters => ({
    claude: {
      command: () => fakeAgentCommand(dirs.agent),
      rules: { session: ClaudeSession, folders: () => [dirs.work], loosestMode: () => loosestMode },
    },
  });
  const start = () => {
    const stop = new AbortController();
    const running = run(dirs.config, { log: () => undefined, signal: stop.signal, starters });
    const end = async () => {
      stop.abort();
      await running;
    };
    cleanups.push(end);
    return end;
  };
  return { ...dirs, start };
}

test("a session on the machine: start, chat, sleep and wake, and nowhere but in its folders", async () => {
  const server = await startServer();
  const box = await machine(server);
  box.start();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  await server.chat(id, "hello");
  expect(existsSync(join(box.agent, `${id}.json`))).toBe(true);
  // Answers go back to the agent too.
  await server.agents.prompt(id, "tool");
  let asked = "";
  const stop = (await server.agents.open(id)).subscribe(({ event }) => {
    if (event.type === "item" && event.item.kind === "permission") asked = event.item.requestId;
  });
  await waitFor(() => expect(asked).not.toBe(""));
  stop();
  server.agents.answerPermission(id, asked, "allow");
  await waitFor(() => expect(server.agents.lastMessage(id)).toBe("permission: allow"));
  await waitFor(() => expect(server.agents.get(id)?.state).toBe("idle"));
  await server.agents.sleepNow(id);
  await server.chat(id, "awake");
  await expect(server.agents.create(temp(), { host: "box" })).rejects.toThrow();
  // The server's own check aside, the machine has its own.
  const outside = join(box.work, "gone");
  await expect(server.agents.create(outside, { host: "box" })).rejects.toThrow("isn't in a folder this machine allows");
});

test("a running turn goes on through a dropped connection, and nothing of it is lost or said twice", async () => {
  const server = await startServer();
  const box = await machine(server);
  box.start();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  await server.agents.prompt(id, "slowly");
  await waitFor(() => expect(server.agents.lastMessage(id)).toContain("3 "));
  server.machines.disconnect("box");
  await expect(server.agents.prompt(id, "meanwhile")).rejects.toBeInstanceOf(HostError);
  expect(server.agents.get(id)?.state).toBe("running");
  const all = Array.from({ length: 20 }, (_, i) => `${i} `).join("");
  await waitFor(() => expect(server.agents.get(id)?.state).toBe("idle"));
  expect(server.agents.lastMessage(id)).toBe(all);
  await server.up();
  await server.chat(id, "after");
});

test("the client restarting cuts its sessions off, and the next prompt loads them again", async () => {
  const server = await startServer();
  const box = await machine(server);
  const end = box.start();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  await server.chat(id, "hello");
  await server.agents.prompt(id, "wait");
  await end();
  await waitFor(() => expect(server.machines.connected("box")).toBe(false));
  box.start();
  await waitFor(() => expect(server.events).toContainEqual({ type: "cut_off", id }));
  await server.up();
  expect(server.agents.get(id)?.state).toBe("idle");
  await server.chat(id, "back");
});

test("background work there that ended with no word of it is ended by the machine's own transcript", async () => {
  const server = await startServer();
  const box = await machine(server);
  box.start();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  const project = join(process.env.HOME as string, ".claude", "projects", "-work");
  mkdirSync(project, { recursive: true });
  const transcript = join(project, `${id}.jsonl`);
  writeFileSync(transcript, `${JSON.stringify({ type: "user", cwd: box.work })}\n`);
  await server.agents.prompt(id, "subagent");
  await waitFor(() => expect(server.agents.get(id)).toMatchObject({ state: "idle", background: 1 }));
  const notice =
    "<task-notification><tool-use-id>agent1</tool-use-id><status>completed</status><summary>x</summary></task-notification>";
  appendFileSync(transcript, `${JSON.stringify({ type: "user", message: { content: notice } })}\n`);
  // The machine was away at the turn's end: the sleep check asks again.
  await server.agents.sleepIdle(3600_000);
  await waitFor(() => expect(server.agents.get(id)?.background).toBeUndefined());
  await server.agents.prompt(id, "subagent ends unnamed");
  await waitFor(() => expect(server.agents.get(id)?.state).toBe("idle"));
  expect(server.agents.get(id)?.background).toBeUndefined();
});

test("a turn the usage limit cuts off there is marked, with its machine", async () => {
  const server = await startServer();
  const box = await machine(server);
  box.start();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  await server.agents.prompt(id, "limit");
  await waitFor(() => expect(server.agents.limitCutOffs()).toMatchObject([{ id, host: "box" }]));
});

test("the server restarting ends the agents of its earlier run, and the session goes on", async () => {
  const first = await startServer();
  const box = await machine(first);
  box.start();
  await first.up();
  const { id } = await first.agents.create(box.work, { host: "box" });
  await first.chat(id, "hello");
  await first.stop();
  const again = await startServer(first.dir, first.port);
  await again.up();
  await again.chat(id, "back");
});

test("a session isn't offered a looser mode than its machine allows, starts in one it does, and can't be put in one", async () => {
  const server = await startServer();
  const box = await machine(server, "default");
  box.start();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box", mode: "bypassPermissions" });
  const modes = () => server.agents.get(id)?.modes;
  expect(modes()?.currentModeId).toBe("default");
  expect(modes()?.availableModes.map((m) => m.id)).not.toContain("bypassPermissions");
  await expect(server.agents.setMode(id, "bypassPermissions")).rejects.toThrow();
  expect(modes()?.currentModeId).toBe("default");
});

test("a file attached to a message is saved on the machine", async () => {
  const server = await startServer();
  const box = await machine(server);
  box.start();
  await server.up();
  const save = (name: string) =>
    server.agents.attach("box", "space-1", async () => "/nowhere", name, Buffer.from("hi").toString("base64"));
  const path = await save("../a b.txt");
  expect(path.startsWith(join(homedir(), ".meatspace", "attachments", "space-1"))).toBe(true);
  expect(readFileSync(path, "utf8")).toBe("hi");
  expect(await save("../a b.txt")).not.toBe(path);
});

test("a host set up over SSH goes over to its client while it's paired, sessions and all, and back", async () => {
  const [work, agent] = [temp(), temp()];
  const { command, args } = fakeAgentCommand(agent);
  const box = { command: [command, ...args], roots: [work] } as RemoteHostSettings;
  const server = await startServer(undefined, undefined, () => ({ box }));
  expect(server.apply("box")).toBe(true);
  expect(server.apply("elsewhere")).toBe(false);
  const { id } = await server.agents.create(work, { host: "box" });
  await server.chat(id, "over ssh");
  await server.agents.prompt(id, "wait");

  const paired = await pair(server.url, server.machines.newCode("box").code);
  const dir = temp();
  saveClientConfig(dir, { server: server.url, ...paired, folders: [work], terminals: false });
  const starters = (): AgentStarters => ({
    claude: {
      command: () => fakeAgentCommand(agent),
      rules: { session: ClaudeSession, folders: () => [work], loosestMode: () => "auto" },
    },
  });
  const stop = new AbortController();
  const running = run(dir, { log: () => undefined, signal: stop.signal, starters });
  cleanups.push(async () => {
    stop.abort();
    await running;
  });
  // The turn over SSH is cut off, to be resumed, rather than left on a process nothing asks any more.
  await waitFor(() => expect(server.events).toContainEqual({ type: "cut_off", id }));
  await server.up();
  expect(server.agents.hostInfo()[1]).toMatchObject({ name: "box", client: true });
  await server.chat(id, "over the client");

  server.machines.remove("box");
  expect(server.agents.hostInfo()[1]).not.toHaveProperty("client");
  await server.chat(id, "over ssh again");
});

test("a machine that was paired and never ran can be removed", async () => {
  const server = await startServer();
  await pair(server.url, server.machines.newCode("box").code);
  server.machines.remove("box");
  expect(server.machines.list()).toEqual([]);
  expect(server.agents.hostInfo()).toHaveLength(1);
});

test("in Admin, changing or removing how a host is reached over SSH leaves its client in use", async () => {
  const dir = temp();
  const ssh: RemoteHostSettings = { command: ["true"], roots: ["/srv"] };
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ hosts: { box: ssh } }));
  const server = await startServer(dir, 0, () => loadSettings(dir).hosts);
  const admin = new HostAdmin(dir, server.agents, () => true, undefined, server.apply);
  const box = await machine(server);
  box.start();
  await server.up();
  expect(admin.save("box", { ...ssh, roots: ["/other"] })).toMatchObject({ client: true, roots: [box.work] });
  admin.remove("box");
  expect(loadSettings(dir).hosts).toEqual({});
  expect(admin.list()[1]).toMatchObject({ name: "box", client: true, connected: true });
  expect(() => admin.remove("box")).toThrow("remove it as a machine");
  expect(admin.save("new", ssh)).not.toHaveProperty("client");
  expect(() => admin.remove("new")).toThrow("spaces are on new");
});
