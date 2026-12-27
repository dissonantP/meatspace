import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { LoosestMode } from "@meatspace/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import { HostAdmin } from "../agents/host-admin";
import type { AnyHostSettings } from "../agents/hosts";
import { type AgentEvent, AgentManager, HostError } from "../agents/manager";
import { Registry } from "../agents/registry";
import { fakeAgentCommand } from "../agents/testing/fake";
import { ClaudeSession } from "../client/agent-rules";
import type { AgentStarters } from "../client/agents";
import { saveClientConfig } from "../client/config";
import { run } from "../client/run";
import { RoleStore } from "../roles/store";
import { loadSettings } from "../settings";
import { useHosts } from "./hosts";
import { chatOnly } from "./levels";
import { Machines } from "./machines";
import { fakeBox } from "./testing/box";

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

async function startServer(dir = temp(), hosts?: Record<string, AnyHostSettings>) {
  const settings = join(dir, "settings.json");
  if (hosts) writeFileSync(settings, JSON.stringify({ hosts }));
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
  const apply = useHosts(machines, agents, { settings: () => loadSettings(dir).hosts });
  const admin = new HostAdmin(
    dir,
    agents,
    chatOnly(),
    () => false,
    undefined,
    apply,
    (host) => machines.tryNow(host),
  );
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await agents.close();
    await machines.close();
  };
  cleanups.push(stop);
  const chat = async (id: string, text: string, reply = `echo: ${text}`) => {
    await agents.prompt(id, text);
    await waitFor(() => expect(agents.lastMessage(id)).toBe(reply));
    await waitFor(() => expect(agents.get(id)?.state).toBe("idle"));
  };
  const up = () => waitFor(() => expect(agents.hostInfo().find((h) => h.name === "box")?.connected).toBe(true));
  return { dir, agents, activity, machines, events, admin, stop, chat, up };
}
type Server = Awaited<ReturnType<typeof startServer>>;

/** The other machine: its folder for work, its agent's transcripts, and its client. */
function machine(server: Server, loosestMode: LoosestMode = "bypassPermissions") {
  const box = fakeBox();
  const dirs = { config: box.dir, work: temp(), agent: temp() };
  saveClientConfig(dirs.config, { folders: [dirs.work], terminals: false, loosestMode });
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
  server.admin.save("box", { client: true, prefix: box.prefix });
  return { ...dirs, prefix: box.prefix, start };
}

test("a session on the machine: start, chat, sleep and wake, and nowhere but in its folders", async () => {
  const server = await startServer();
  const box = machine(server);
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
  const box = machine(server);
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
  const box = machine(server);
  writeFileSync(join(box.agent, "effort"), "");
  const end = box.start();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  await server.chat(id, "hello");
  // At low effort, which isn't put back once the agent is gone.
  await server.agents.prompt(id, "tool", { fast: true });
  const logged = () => server.activity.events(id).map((e) => e.type);
  await waitFor(() => expect(logged()).toContain("permission_request"));
  await end();
  await waitFor(() => expect(server.machines.connected("box")).toBe(false));
  box.start();
  await waitFor(() => expect(server.events).toContainEqual({ type: "cut_off", id }));
  await server.up();
  expect(server.agents.get(id)?.state).toBe("idle");
  expect(logged()).not.toContain("error");
  await server.chat(id, "back");
});

test("background work there that ended with no word of it is ended by the machine's own transcript", async () => {
  const server = await startServer();
  const box = machine(server);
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
  const box = machine(server);
  box.start();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  await server.agents.prompt(id, "limit");
  await waitFor(() => expect(server.agents.limitCutOffs()).toMatchObject([{ id, host: "box" }]));
});

test("the server restarting ends the agents of its earlier run, and the session goes on", async () => {
  const first = await startServer();
  const box = machine(first);
  box.start();
  await first.up();
  const { id } = await first.agents.create(box.work, { host: "box" });
  await first.chat(id, "hello");
  await first.stop();
  const again = await startServer(first.dir);
  await again.up();
  await again.chat(id, "back");
});

test("a session isn't offered a looser mode than its machine allows, starts in one it does, and can't be put in one", async () => {
  const server = await startServer();
  const box = machine(server, "default");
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
  const box = machine(server);
  box.start();
  await server.up();
  const save = (name: string) =>
    server.agents.attach("box", "space-1", async () => "/nowhere", name, Buffer.from("hi").toString("base64"));
  const path = await save("../a b.txt");
  expect(path.startsWith(join(homedir(), ".meatspace", "attachments", "space-1"))).toBe(true);
  expect(readFileSync(path, "utf8")).toBe("hi");
  expect(await save("../a b.txt")).not.toBe(path);
});

test("a host set up over SSH goes over to its client, sessions and all, and back", async () => {
  const [work, agent] = [temp(), temp()];
  const { command, args } = fakeAgentCommand(agent);
  const ssh: AnyHostSettings = { level: "chat-only", command: [command, ...args], roots: [work] };
  const server = await startServer(undefined, { box: ssh });
  const { id } = await server.agents.create(work, { host: "box" });
  await server.chat(id, "over ssh");
  await server.agents.prompt(id, "wait");

  const box = fakeBox();
  const pidFile = join(box.home, "pid");
  saveClientConfig(box.dir, { folders: [work], terminals: false });
  const starters = (): AgentStarters => ({
    claude: {
      command: () => ({
        command: "sh",
        args: ["-c", 'echo $$ > "$0"; exec "$@"', pidFile, command, ...args],
      }),
      rules: { session: ClaudeSession, folders: () => [work], loosestMode: () => "auto" },
    },
  });
  const stop = new AbortController();
  const running = run(box.dir, { log: () => undefined, signal: stop.signal, starters });
  cleanups.push(async () => {
    stop.abort();
    await running;
  });
  server.admin.save("box", { client: true, prefix: box.prefix });
  expect(loadSettings(server.dir).hosts.box).toEqual({ level: "chat-only", client: true, prefix: box.prefix });
  // The turn over SSH is cut off, to be resumed, rather than left on a process nothing asks any more.
  await waitFor(() => expect(server.events).toContainEqual({ type: "cut_off", id }));
  await server.up();
  expect(server.agents.hostInfo()[1]).toMatchObject({ name: "box", client: true, prefix: box.prefix });
  await server.chat(id, "over the client");

  const pid = Number(readFileSync(pidFile, "utf8"));
  server.admin.save("box", ssh);
  // Two agents would go on with one session otherwise.
  await waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  expect(server.machines.list()).toEqual([]);
  expect(server.agents.hostInfo()[1]).not.toHaveProperty("client");
  await server.chat(id, "over ssh again");
});

test("a host whose client can't be reached says why, and is tried at once when it's checked", async () => {
  const server = await startServer();
  const box = machine(server);
  await waitFor(() => expect(server.admin.list()[1]?.error).toContain("isn't running there"));
  box.start();
  expect((await server.admin.check("box")).host).toMatchObject({ connected: true, roots: [box.work] });
});

test("a host with a client is removed for good, and its client goes on", async () => {
  const server = await startServer();
  machine(server).start();
  await server.up();
  server.admin.remove("box");
  expect(server.admin.list()).toHaveLength(1);
  expect(server.machines.list()).toEqual([]);
  expect(readFileSync(join(server.dir, "machines.json"), "utf8")).not.toContain("box");
});
