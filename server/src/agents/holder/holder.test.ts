import { EventEmitter } from "node:events";
import { PassThrough, Readable, Writable } from "node:stream";
// Unstable: the stable schema refuses `acp` MCP servers (MCP-over-ACP).
import * as acp from "@agentclientprotocol/sdk/unstable";
import { expect, test, vi } from "vitest";
import type { AgentProcess } from "../process";
import { HolderClient, type ToolsHandler } from "./client";
import { callId, currentCall, onceAnswered } from "./current-call";
import { Holder } from "./holder";
import type { CommandBody, HolderMessage, SessionEvent } from "./protocol";

const options = [{ optionId: "yes", name: "Yes", kind: "allow_once" as const }];
const cancelled = { outcome: { outcome: "cancelled" } };
const yes = { outcome: { outcome: "selected" as const, optionId: "yes" } };

/** An agent in this process: `turn` runs each prompt, and `ids` are what its new sessions are called. */
function fakeAgent(turn: (client: acp.AgentContext, text: string, server?: string) => Promise<void>, ids = ["s"]) {
  const [toAgent, fromAgent] = [new PassThrough(), new PassThrough()];
  const servers = new Map<string, string>();
  const say = (client: acp.AgentContext, sessionId: string, text: string) =>
    client.notify(acp.methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    });
  const serve = (id: string, given: unknown[]) => {
    const own = (given as { serverId?: string }[]).find((s) => s.serverId)?.serverId;
    if (own) servers.set(id, own);
  };
  acp
    .agent({ name: "fake" })
    .onRequest(acp.methods.agent.initialize, () => ({
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true },
    }))
    .onRequest(acp.methods.agent.session.new, async ({ params, client }) => {
      const sessionId = ids.shift() ?? "s";
      serve(sessionId, params.mcpServers);
      // Before anyone can know the session.
      await say(client, sessionId, "early");
      return { sessionId };
    })
    .onRequest(acp.methods.agent.session.load, async ({ params, client }) => {
      if (params.sessionId === "missing") throw acp.RequestError.resourceNotFound("missing");
      serve(params.sessionId, params.mcpServers);
      await say(client, params.sessionId, "replayed");
      return {};
    })
    .onRequest(acp.methods.agent.session.close, () => ({}))
    .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
      const [block] = params.prompt;
      await turn(client, block?.type === "text" ? block.text : "", servers.get(params.sessionId));
      return { stopReason: "end_turn" };
    })
    .connect(acp.ndJsonStream(Writable.toWeb(fromAgent), Readable.toWeb(toAgent) as ReadableStream<Uint8Array>));
  const process = Object.assign(new EventEmitter(), {
    stdin: toAgent,
    stdout: fromAgent,
    stderr: new PassThrough(),
    stop: vi.fn(() => void process.emit("exit", null, "SIGTERM")),
  });
  return process satisfies AgentProcess;
}

/** A holder with that agent, and all it says to the server attached to it. */
async function start(...agent: Parameters<typeof fakeAgent>) {
  const process = fakeAgent(...agent);
  const holder = new Holder(() => process);
  const said: HolderMessage[] = [];
  const attachment = holder.attach((m) => said.push(m));
  let count = 0;
  const send = (command: CommandBody) => {
    const id = `c${++count}`;
    attachment.send({ id, ...command });
    return id;
  };
  const events = () => said.flatMap((m) => (m.type === "event" ? [m.event] : []));
  /** Sends it, and waits for what it comes to. */
  const run = async (command: CommandBody) => {
    const id = send(command);
    return vi.waitFor(() => {
      const done = [...said, ...events()].find((m) => m.type === "done" && m.command === id);
      if (done?.type !== "done") throw new Error(`${command.type} isn't done`);
      return done.outcome;
    });
  };
  const adapter = `c${count + 1}`;
  await run({ type: "adapter_start", cli: "claude", clientCapabilities: {} });
  const params = { cwd: "/x", mcpServers: [] };
  const prompt = (text: string) =>
    ({ type: "prompt", adapter, session: "s", prompt: [{ type: "text", text }] }) satisfies CommandBody;
  return { holder, process, said, attachment, send, run, events, adapter, params, prompt };
}

const brief = (e: SessionEvent) =>
  e.type === "update" && e.update.update.sessionUpdate === "agent_message_chunk"
    ? `${e.n} ${(e.update.update.content as acp.TextContent).text}`
    : `${e.n} ${e.type}`;
const permission = { sessionId: "s", toolCall: { toolCallId: "t" }, options };

test("one server at a time; the next one gets what's there and what wasn't confirmed", async () => {
  let asked: unknown;
  const { holder, attachment, run, send, events, adapter, params, prompt } = await start(async (client) => {
    asked = await client.request(acp.methods.client.session.requestPermission, permission);
  });
  await run({ type: "start", adapter, params });
  const turn = send(prompt("go"));
  const request = await vi.waitFor(() => {
    const e = events().find((e) => e.type === "request");
    if (e?.type !== "request") throw new Error("nothing asked");
    return e.request;
  });
  expect(() => holder.attach(() => undefined)).toThrow("another server is attached");
  attachment.confirm("s", 1);
  attachment.detach();
  expect(() => attachment.send({ id: "late", ...prompt("no") })).toThrow("isn't attached");

  const said: HolderMessage[] = [];
  const next = holder.attach((m) => said.push(m));
  expect(next).toMatchObject({
    holder: attachment.holder,
    generation: 2,
    snapshot: {
      adapters: [{ adapter, cli: "claude", ready: true }],
      sessions: [{ session: "s", adapter, n: 2, prompt: turn }],
      requests: [{ request, session: "s", kind: "permission" }],
      calls: [],
    },
  });
  expect(next.events.map(brief)).toEqual(["2 request"]);
  // The one before can't touch it any more.
  expect(() => attachment.confirm("s", 2)).toThrow("isn't attached");
  next.send({ id: "a", type: "answer", request, answer: yes });
  await vi.waitFor(() => expect(asked).toEqual(yes));
  await vi.waitFor(() =>
    expect(said.map((m) => m.type === "event" && brief(m.event))).toEqual(["3 answered", "4 done"]),
  );
});

test("what a session says before its start is answered is nobody's", async () => {
  const { run, events, adapter, params } = await start(async () => undefined);
  expect(await run({ type: "start", adapter, params })).toMatchObject({ result: { sessionId: "s" } });
  expect(events().map(brief)).toEqual(["1 done"]);
});

test("a session's numbers go on over a close and a load; its replay comes before the load is done", async () => {
  const { run, events, adapter, params } = await start(async () => undefined);
  await run({ type: "start", adapter, params });
  await run({ type: "close", adapter, session: "s" });
  await run({ type: "load", adapter, params: { ...params, sessionId: "s" } });
  expect(events().map(brief)).toEqual(["1 done", "2 done", "3 replayed", "4 done"]);
});

test("a start that's given the id of a loaded session fails, and leaves that one alone", async () => {
  const { attachment, holder, run, adapter, params, prompt } = await start(async () => undefined, ["s", "s"]);
  await run({ type: "start", adapter, params });
  expect(await run({ type: "start", adapter, params })).toMatchObject({
    error: { message: "session s is loaded already" },
  });
  expect(await run(prompt("still there?"))).toMatchObject({ result: { stopReason: "end_turn" } });
  attachment.detach();
  expect(holder.attach(() => undefined).snapshot.sessions).toHaveLength(1);
});

test("a load that fails leaves no session", async () => {
  const { attachment, holder, run, adapter, params } = await start(async () => undefined);
  expect(await run({ type: "load", adapter, params: { ...params, sessionId: "missing" } })).toHaveProperty("error");
  attachment.detach();
  expect(holder.attach(() => undefined).snapshot.sessions).toEqual([]);
});

test("only the first answer to a request counts", async () => {
  const answers: unknown[] = [];
  const { run, send, events, adapter, params, prompt } = await start(async (client) => {
    answers.push(await client.request(acp.methods.client.session.requestPermission, permission));
  });
  await run({ type: "start", adapter, params });
  const turn = run(prompt("go"));
  const request = await vi.waitFor(() => {
    const e = events().find((e) => e.type === "request");
    if (e?.type !== "request") throw new Error("nothing asked");
    return e.request;
  });
  send({ type: "answer", request, answer: yes });
  send({ type: "answer", request, answer: { outcome: { outcome: "cancelled" } } });
  await turn;
  send({ type: "answer", request, answer: { outcome: { outcome: "cancelled" } } });
  expect(answers).toEqual([yes]);
  expect(events().filter((e) => e.type === "answered")).toHaveLength(1);
});

test("closing a session withdraws what it asks; a request for a session that isn't there is cancelled", async () => {
  const answers: unknown[] = [];
  const { run, send, events, adapter, params, prompt } = await start(async (client, text) => {
    answers.push(
      await client.request(acp.methods.client.session.requestPermission, { ...permission, sessionId: text }),
    );
  });
  await run({ type: "start", adapter, params });
  await run(prompt("someone-else"));
  expect(answers).toEqual([cancelled]);
  send(prompt("s"));
  await vi.waitFor(() => expect(events().some((e) => e.type === "request")).toBe(true));
  await run({ type: "close", adapter, session: "s" });
  await vi.waitFor(() => expect(answers).toEqual([cancelled, cancelled]));
  expect(events().map(brief).slice(-2)).toEqual(["4 withdrawn", "5 done"]);
});

test("stopping an adapter lets go of its sessions' events", async () => {
  const { attachment, holder, run, adapter, params } = await start(async () => undefined);
  await run({ type: "start", adapter, params });
  await run({ type: "adapter_stop", adapter });
  attachment.detach();
  const next = holder.attach(() => undefined);
  expect(next.snapshot.sessions).toEqual([]);
  expect(next.events).toEqual([]);
});

test("an adapter that ends takes its sessions with it, each told by an event", async () => {
  const { process, run, said, send, adapter, params, prompt } = await start(() => new Promise(() => undefined));
  await run({ type: "start", adapter, params });
  const turn = send(prompt("go"));
  process.emit("exit", 1, null);
  await vi.waitFor(() => expect(said).toContainEqual({ type: "adapter_exited", adapter, status: { exitCode: 1 } }));
  const gone = said.findIndex((m) => m.type === "adapter_gone");
  expect(said[gone]).toMatchObject({ adapter, events: [{ session: "s", n: 2, type: "gone" }] });
  // The turn's end comes after, and belongs to no session any more.
  expect(said.findIndex((m) => m.type === "done" && m.command === turn)).toBeGreaterThan(gone);
  expect(await run(prompt("again"))).toMatchObject({ error: { message: "the session isn't loaded" } });
});

test("an adapter that's stopped is no longer heard of", async () => {
  const { process, run, said, adapter, params } = await start(async () => undefined);
  await run({ type: "start", adapter, params });
  await run({ type: "adapter_stop", adapter });
  expect(process.stop).toHaveBeenCalled();
  expect(said.some((m) => m.type === "adapter_gone" || m.type === "adapter_exited")).toBe(false);
});

/** A client whose session has `handler` as its tools, with an agent that calls them and keeps what it gets. */
async function withTools(handler: ToolsHandler["handler"]) {
  const got: unknown[] = [];
  const mcp = new acp.McpOverAcpCaller({ clientInfo: { name: "fake", version: "0" } });
  const giveUp = new AbortController();
  const process = fakeAgent(async (client, text, server) => {
    const call = mcp.request(client, server ?? "none", "tools/call", { name: text }, { signal: giveUp.signal });
    got.push(await call.catch((e: Error) => e.message));
  });
  const client = new HolderClient(new Holder(() => process), "host");
  const { id, started } = client.startAdapter(
    { type: "adapter_start", cli: "claude", clientCapabilities: {} },
    {
      event: (e) => e.type === "done" && client.done(e.command, e.outcome),
      gone: () => undefined,
      exited: () => undefined,
    },
  );
  await started;
  const close = vi.fn(async () => undefined);
  const tools = client.serve({ handler, close });
  const params = { cwd: "/x", mcpServers: [tools as unknown as acp.McpServer] };
  await client.request({ type: "start", adapter: id, params } as CommandBody);
  const call = (text: string) =>
    client.request({ type: "prompt", adapter: id, session: "s", prompt: [{ type: "text", text }] });
  return { client, got, giveUp, tools, close, call };
}

test("the server runs a session's tools; its answer or its error goes to the agent", async () => {
  const { got, call } = await withTools(async ({ params }) => {
    const { name } = params as { name: string };
    if (name === "bad") throw new Error("broken tool");
    return { result: { content: [{ type: "text", text: `ran ${name}` }] } } as never;
  });
  await call("good");
  await call("bad");
  expect(JSON.stringify(got[0])).toContain("ran good");
  expect(JSON.stringify(got[1])).toContain("MCP server handler failed");
});

test("a call the agent gives up on is aborted at the server; tools that aren't served any more fail", async () => {
  let signal: AbortSignal | undefined;
  const { client, got, giveUp, tools, close, call } = await withTools((context) => {
    signal = context.signal;
    return new Promise(() => undefined);
  });
  const turn = call("slow");
  await vi.waitFor(() => expect(signal).toBeDefined());
  giveUp.abort();
  await turn;
  await vi.waitFor(() => expect(signal?.aborted).toBe(true));
  await client.unserve(tools);
  expect(close).toHaveBeenCalledTimes(1);
  expect(got).toHaveLength(1);
});

test("a tool knows its call: one id for it at every server, and when the agent has the answer", async () => {
  const seen: (ReturnType<typeof currentCall> & { told: boolean })[] = [];
  const { got, call } = await withTools(async () => {
    await Promise.resolve();
    const now = { ...(currentCall() as NonNullable<ReturnType<typeof currentCall>>), told: false };
    now.onceAnswered(() => {
      now.told = true;
    });
    seen.push(now);
    return { result: { content: [{ type: "text", text: "ran" }] } } as never;
  });
  await call("one");
  await call("two");
  expect(got).toHaveLength(2);
  await vi.waitFor(() => expect(seen.map((c) => c.told)).toEqual([true, true]));
  expect(seen[0]).toMatchObject({ host: "host", id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(seen[0]?.id).not.toBe(seen[1]?.id);
  expect(callId("a", "x")).toBe(callId("a", "x"));
  expect(callId("a", "x")).not.toBe(callId("b", "x"));
});

test("what a call tells an agent doesn't count as told if the agent gave up on it", async () => {
  const told = vi.fn();
  let answer!: () => void;
  const { giveUp, call } = await withTools(async () => {
    onceAnswered(told);
    await new Promise<void>((resolve) => (answer = resolve));
    return { result: { content: [] } } as never;
  });
  const turn = call("slow");
  await vi.waitFor(() => expect(answer).toBeDefined());
  giveUp.abort();
  await turn;
  answer();
  await new Promise((r) => setTimeout(r, 20));
  expect(told).not.toHaveBeenCalled();
});

test("a server that's stopping leaves new calls with the holder", async () => {
  const handler = vi.fn(async () => ({ result: { content: [] } }) as never);
  const { client, got, call } = await withTools(handler);
  client.takeNoCalls();
  void call("late");
  await new Promise((r) => setTimeout(r, 50));
  expect(handler).not.toHaveBeenCalled();
  expect(got).toEqual([]);
});

test("a command that comes again is done once", async () => {
  let prompts = 0;
  const { run, events, adapter, params, prompt, attachment } = await start(async () => void prompts++);
  await run({ type: "start", adapter, params });
  const command = { ...prompt("go"), id: "same" };
  attachment.send(command);
  attachment.send(command);
  await vi.waitFor(() => expect(events().some((e) => e.type === "done" && e.command === "same")).toBe(true));
  await new Promise((r) => setTimeout(r, 20));
  expect(prompts).toBe(1);
});
