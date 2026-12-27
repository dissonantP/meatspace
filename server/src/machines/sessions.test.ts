import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { spawnAgent } from "../agents/holder/process";
import type { AnyHostSettings } from "../agents/hosts";
import { HostError } from "../agents/manager";
import { fakeAgentCommand } from "../agents/testing/fake";
import { ClaudeSession } from "../client/agent-rules";
import { type AgentStarters, AgentsInHere } from "../client/agents";
import { saveClientConfig } from "../client/config";
import { run } from "../client/run";
import { loadSettings } from "../settings";
import { fakeBox } from "./testing/box";
import { cleanups, machine, startServer, temp, waitFor } from "./testing/sessions";

vi.setConfig({ testTimeout: 40_000 });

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

test("with an older client, the server restarting ends the agents of its earlier run, and the session goes on", async () => {
  const first = await startServer();
  const box = machine(first);
  box.startOld();
  await first.up();
  expect(first.machines.holdsAgents("box")).toBe(false);
  const { id } = await first.agents.create(box.work, { host: "box" });
  await first.chat(id, "hello");
  await first.agents.prompt(id, "wait");
  await first.stop();
  const again = await startServer(first.dir);
  await again.up();
  expect(again.agents.get(id)?.state).toBe("idle");
  await again.chat(id, "back");
});

test("a turn on a machine with an older client goes on through a dropped connection", async () => {
  const server = await startServer();
  const box = machine(server);
  box.startOld();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  await server.agents.prompt(id, "slowly");
  await waitFor(() => expect(server.agents.lastMessage(id)).toContain("3 "));
  server.machines.disconnect("box");
  await waitFor(() => expect(server.agents.get(id)?.state).toBe("idle"));
  expect(server.agents.lastMessage(id)).toBe(Array.from({ length: 20 }, (_, i) => `${i} `).join(""));
  await server.up();
  await server.chat(id, "after");
});

test("a machine's client that runs the agents itself keeps them through a restart of the server, with no turn cut off", async () => {
  const first = await startServer();
  const box = machine(first);
  box.start();
  await first.up();
  const { id } = await first.agents.create(box.work, { host: "box" });
  await first.agents.prompt(id, "slowly");
  await first.stop();
  const again = await startServer(first.dir);
  await waitFor(() => expect(again.events).toContainEqual({ type: "went_on", id }));
  await waitFor(() => expect(again.agents.get(id)?.state).toBe("idle"));
  expect(again.events.map((e) => e.type)).not.toContain("cut_off");
  await again.chat(id, "back");
});

test("a client that's updated goes over to the new way, and back, with the turn there resumed each time", async () => {
  const server = await startServer();
  const box = machine(server);
  let end = box.startOld();
  await server.up();
  const { id } = await server.agents.create(box.work, { host: "box" });
  await server.chat(id, "hello");
  for (const start of [box.start, box.startOld]) {
    await server.agents.prompt(id, "wait");
    server.events.length = 0;
    await end();
    end = start();
    await server.back();
    await waitFor(() => expect(server.events.map((e) => e.type)).toContain("cut_off"));
    await server.chat(id, "there");
  }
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
      rules: { session: ClaudeSession, folders: () => [work], loosestMode: () => "auto" },
    },
  });
  const agents = new AgentsInHere(() =>
    spawnAgent({ command: "sh", args: ["-c", 'echo $$ > "$0"; exec "$@"', pidFile, command, ...args] }),
  );
  const stop = new AbortController();
  const running = run(box.dir, { log: () => undefined, signal: stop.signal, starters, agents });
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
