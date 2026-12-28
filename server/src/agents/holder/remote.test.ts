import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { fakeAgentCommand } from "../testing/fake";
import { Holder } from "./holder";
import { SECRET, SOCKET } from "./places";
import { spawnAgent } from "./process";
import type { Attachment, HolderMessage } from "./protocol";
import { RemoteHolder } from "./remote";
import { serveHolder } from "./serve";

const folder = () => mkdtempSync(join(tmpdir(), "meatspace-holder-"));

async function served() {
  const dir = folder();
  const holder = new Holder(() => spawnAgent(fakeAgentCommand(folder())));
  const server = await serveHolder(holder, dir);
  onTestFinished(async () => {
    holder.end();
    await server.close();
  });
  return { dir, server, remote: new RemoteHolder(dir, 1000) };
}

test("a server attaches through a socket and a secret that only the owner can open", async () => {
  const { dir, remote } = await served();
  for (const file of [SOCKET, SECRET]) expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);
  const secret = readFileSync(join(dir, SECRET), "utf8");
  const next = await served();
  expect(readFileSync(join(next.dir, SECRET), "utf8")).not.toBe(secret);

  const first = await remote.attach(() => undefined, vi.fn());
  expect(first).toMatchObject({ pid: process.pid, generation: 1, events: [], snapshot: { sessions: [] } });
  // One at a time, until the first lets go.
  await expect(new RemoteHolder(dir, 0).attach(() => undefined, vi.fn())).rejects.toThrow("409");
  first.detach();
  expect(await remote.attach(() => undefined, vi.fn())).toMatchObject({ generation: 2, holder: first.holder });
});

test("without the secret, or in a folder others can open, nobody attaches", async () => {
  const { dir } = await served();
  writeFileSync(join(dir, SECRET), "wrong");
  await expect(new RemoteHolder(dir, 0).attach(() => undefined, vi.fn())).rejects.toThrow("401");
  const open = folder();
  chmodSync(open, 0o755);
  await expect(serveHolder(new Holder(vi.fn()), open)).rejects.toThrow("isn't its owner's alone");
});

test("a holder that speaks another version is ended, and the one that starts in its place attached to", async () => {
  const dir = folder();
  const old = new Holder(() => spawnAgent(fakeAgentCommand(folder())));
  const attach = old.attach.bind(old);
  const its = spawn("sleep", ["600"]);
  old.attach = async (...args) => ({ ...(await attach(...args)), protocol: 2 as never, pid: its.pid ?? 0 });
  let served = await serveHolder(old, dir);
  onTestFinished(() => served.close());
  const next = new Holder(() => spawnAgent(fakeAgentCommand(folder())));
  its.once("exit", async () => {
    await served.close();
    served = await serveHolder(next, dir);
  });
  const lost = vi.fn();
  const { holder } = await new RemoteHolder(dir, 5000).attach(() => undefined, lost);
  expect(holder).toBe((next as unknown as { id: string }).id);
  expect(lost).not.toHaveBeenCalled();
});

test("one that nothing else starts is started when it doesn't answer, and only one serves a folder", async () => {
  const dir = folder();
  const holder = new Holder(() => spawnAgent(fakeAgentCommand(folder())));
  let serving: ReturnType<typeof serveHolder> | undefined;
  const start = () => {
    serving ??= serveHolder(holder, dir);
  };
  const attachment = await new RemoteHolder(dir, 5000, start).attach(() => undefined, vi.fn());
  onTestFinished(async () => {
    holder.end();
    await (await serving)?.close();
  });
  expect(attachment.pid).toBe(process.pid);
  await expect(serveHolder(new Holder(vi.fn()), dir)).rejects.toThrow("already running");
});

test("while the listener still has much of what it was told, the rest waits, and nothing is lost", async () => {
  const dir = folder();
  const holder = new Holder(() => spawnAgent(fakeAgentCommand(folder())));
  let say!: (message: HolderMessage) => void;
  const attach = holder.attach.bind(holder);
  holder.attach = (listener, ...rest) => {
    say = listener;
    return attach(listener, ...rest);
  };
  const served = await serveHolder(holder, dir);
  onTestFinished(() => served.close());
  const heard: string[] = [];
  let backlog = 2 * 1024 * 1024;
  const { detach } = await new RemoteHolder(dir).attach(
    (m) => heard.push((m as { call: string }).call.slice(100_000)),
    () => undefined,
    () => backlog,
  );
  for (let n = 0; n < 100; n++) say({ type: "tool_call_gone", call: `${" ".repeat(100_000)}${n}` });
  await new Promise((r) => setTimeout(r, 300));
  expect(heard.length).toBeLessThan(10);
  backlog = 0;
  await vi.waitFor(() => expect(heard).toEqual(Array.from({ length: 100 }, (_, n) => String(n))));
  detach();
});

const startSession = (attachment: Attachment) => {
  attachment.send({ id: "a", type: "adapter_start", cli: "claude", clientCapabilities: {} });
  attachment.send({ id: "s", type: "start", adapter: "a", params: { cwd: tmpdir(), mcpServers: [] } });
};

test("a session goes on under the next server, and what it said meanwhile isn't lost", async () => {
  const { remote } = await served();
  const said: HolderMessage[] = [];
  const lost = vi.fn();
  const first = await remote.attach((m) => said.push(m), lost);
  first.send({ id: "a", type: "adapter_start", cli: "claude", clientCapabilities: {} });
  await vi.waitFor(() => expect(said).toHaveLength(1));
  first.send({ id: "s", type: "start", adapter: "a", params: { cwd: tmpdir(), mcpServers: [] } });
  const session = await vi.waitFor(() => {
    const started = said.find((m) => m.type === "event" && m.event.type === "done" && m.event.command === "s");
    if (started?.type !== "event") throw new Error("not started");
    return started.event.session;
  });
  first.confirm(session, Number.MAX_SAFE_INTEGER);
  first.send({ id: "p", type: "prompt", adapter: "a", session, prompt: [{ type: "text", text: "hello" }] });
  first.detach();
  // A second one while the turn's end is on its way, or after: it's in what's held, or comes.
  const next: HolderMessage[] = [];
  const second = await remote.attach((m) => next.push(m), lost);
  await vi.waitFor(() => {
    const events = [...second.events, ...next.flatMap((m) => (m.type === "event" ? [m.event] : []))];
    expect(events.at(-1)).toMatchObject({
      type: "done",
      command: "p",
      outcome: { result: { stopReason: "end_turn" } },
    });
    const from = events[0]?.n ?? 0;
    expect(events.map((e) => e.n)).toEqual(events.map((_, i) => from + i));
  });
  expect(second.snapshot.sessions.map((s) => s.session)).toEqual([session]);
  expect(lost).not.toHaveBeenCalled();
});

test("a holder that ends is lost once, and one that starts later is waited for", async () => {
  const { dir, server, remote } = await served();
  const lost = vi.fn();
  startSession(await remote.attach(() => undefined, lost));
  await server.close();
  await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
  const waiting = remote.attach(() => undefined, vi.fn());
  await new Promise((r) => setTimeout(r, 300));
  const again = await serveHolder(new Holder(vi.fn()), dir);
  expect(await waiting).toMatchObject({ generation: 1 });
  await again.close();
});
