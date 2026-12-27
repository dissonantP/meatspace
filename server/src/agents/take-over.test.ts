import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChatItem, DEFAULT_HOST } from "@meatspace/shared";
import { expect, onTestFinished, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import { RoleStore } from "../roles/store";
import type { ToolsHandler } from "./holder/client";
import { Holder } from "./holder/holder";
import { spawnAgent } from "./holder/process";
import type { HolderInterface, HolderMessage } from "./holder/protocol";
import { RemoteHolder } from "./holder/remote";
import { serveHolder } from "./holder/serve";
import { type AgentEvent, AgentManager, type AgentManagerOptions } from "./manager";
import { Registry } from "./registry";
import { fakeAgentCommand } from "./testing/fake";
import { pendingWakeup } from "./wakeups";

const tmp = () => mkdtempSync(join(tmpdir(), "meatspace-take-over-"));

/** A machine whose agents run in a process of their own, on which one server after another starts. */
async function machine() {
  const dir = tmp();
  const socket = tmp();
  const run = async () => {
    const holder = new Holder(() => spawnAgent(fakeAgentCommand(dir)));
    const served = await serveHolder(holder, socket);
    return {
      holder,
      end: async () => {
        holder.end();
        await served.close();
      },
    };
  };
  let running = await run();
  const servers: AgentManager[] = [];
  onTestFinished(async () => {
    for (const agents of servers) await agents.close();
    await running.end();
  });
  type Opts = Partial<AgentManagerOptions>;
  const reach = () => new RemoteHolder(socket, 1000);
  const start = async (opts: Opts | ((activity: ActivityLog) => Opts) = {}, connect?: HolderInterface) => {
    const activity = new ActivityLog(dir);
    const registry = new Registry(dir);
    const agents = new AgentManager({
      registry,
      roles: new RoleStore(join(dir, "claude", "agents"), dir),
      roots: [dir],
      command: { command: "false", args: [] },
      holder: connect ?? reach(),
      record: activity.record,
      handling: activity.handling,
      messageOpen: activity.messageOpen,
      history: (id) => activity.events(id),
      ...(typeof opts === "function" ? opts(activity) : opts),
    });
    servers.push(agents);
    const events: string[] = [];
    agents.on((e) => void events.push(e.type));
    const taken = agents.left();
    return {
      agents,
      activity,
      registry,
      events,
      taken,
      chat: async (id: string) => said(await agents.open(id)),
      state: (id: string) => agents.get(id)?.state,
      stop: async () => {
        agents.takeNoMore();
        await agents.close();
        activity.flushAll((id) => agents.goesOn(id));
      },
    };
  };
  /** The process the agents run in dies, and a new one starts. */
  const restartHolder = async () => {
    await running.end();
    running = await run();
  };
  return { dir, holder: running.holder, reach, start, restartHolder };
}

/** The chat as someone who opens it sees it. */
function said(live: Awaited<ReturnType<AgentManager["open"]>>): string[] {
  const items: ChatItem[] = [];
  live.subscribe(({ event }) => {
    if (event.type === "item") items[event.index] = event.item;
  })();
  return items.map((item) => {
    if (item.kind === "message")
      return `${item.role}: ${item.content.map((b) => (b.type === "text" ? b.text : "")).join("")}`;
    if (item.kind === "tool_call") return `${item.toolCall.title}: ${item.toolCall.status}`;
    if (item.kind === "permission" || item.kind === "question")
      return `${item.kind}: ${item.outcome ? JSON.stringify(item.outcome) : "open"}`;
    return item.kind;
  });
}

const slowly = Array.from({ length: 20 }, (_, i) => `${i} `).join("");

/** The log's lines without what differs each time. */
const lines = (activity: ActivityLog, id: string) => activity.events(id).map((e) => e.type);

test("a turn goes on over a restart, and its chat and log are as if there was none", async () => {
  const { dir, start } = await machine();
  const first = await start();
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  await first.agents.prompt(id, "hello", { fromUser: true });
  await vi.waitFor(() => expect(first.state(id)).toBe("idle"));
  await first.agents.prompt(id, "slowly", { fromUser: true });
  await vi.waitFor(async () => expect((await first.chat(id)).at(-1)).toContain("3 "));
  await first.stop();
  expect(lines(first.activity, id)).not.toContain("server_stopping");

  const second = await start();
  expect(second.taken).toEqual([id]);
  expect(second.state(id)).toBe("running");
  await second.agents.goOn();
  await vi.waitFor(() => expect(second.state(id)).toBe("idle"), 3000);
  expect(await second.chat(id)).toEqual(["user: hello", "agent: echo: hello", "user: slowly", `agent: ${slowly}`]);
  expect(second.activity.events(id).flatMap((e) => (e.type === "message" ? [e.text] : []))).toEqual([
    "echo: hello",
    slowly,
  ]);
  expect(lines(second.activity, id).filter((t) => t === "turn_end")).toHaveLength(2);
  expect(second.events).toContain("turn_end");
  await second.agents.prompt(id, "again", { fromUser: true });
  await vi.waitFor(async () => expect((await second.chat(id)).at(-1)).toBe("agent: echo: again"));
});

test("a turn that ended while no server ran is ended by the next one", async () => {
  const { dir, start } = await machine();
  const first = await start();
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  await first.agents.prompt(id, "slowly", { fromUser: true });
  await first.stop();
  await new Promise((r) => setTimeout(r, 1500));
  const second = await start();
  expect(second.state(id)).toBe("running");
  expect(second.events).toEqual([]);
  await second.agents.goOn();
  expect(second.state(id)).toBe("idle");
  expect(second.events).toContain("turn_end");
  expect(await second.chat(id)).toEqual(["user: slowly", `agent: ${slowly}`]);
  // All of it is written down, so a third one has nothing to handle.
  await second.stop();
  const third = await start();
  await third.agents.goOn();
  expect(third.state(id)).toBe("idle");
  expect(third.events).not.toContain("turn_end");
  expect(await third.chat(id)).toEqual(["user: slowly", `agent: ${slowly}`]);
});

test("a turn's end that not everyone had heard of is told again by the next server, once", async () => {
  const { dir, start } = await machine();
  const first = await start();
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  await first.agents.prompt(id, "hello", { fromUser: true });
  await vi.waitFor(() => expect(first.state(id)).toBe("idle"));
  await first.stop();
  // As if the server was killed between the two lines.
  const path = join(dir, "log", `${id}.jsonl`);
  const log = readFileSync(path, "utf8").trimEnd().split("\n");
  const told = log.findIndex((line) => JSON.parse(line).type === "turn_told");
  expect(told).toBeGreaterThan(0);
  writeFileSync(path, `${log.toSpliced(told, 1).join("\n")}\n`);

  const heard: AgentEvent[] = [];
  for (let i = 0; i < 2; i++) {
    const next = await start();
    next.agents.on((e) => void (e.type === "turn_end" && heard.push(e)));
    await next.agents.goOn();
    expect(await next.chat(id)).toEqual(["user: hello", "agent: echo: hello"]);
    await next.stop();
  }
  expect(heard).toEqual([
    expect.objectContaining({ id, stopReason: "end_turn", fromUser: true, reply: "echo: hello" }),
  ]);
});

test("agents whose tools or hooks a new server gives differently are loaded again once they're quiet", async () => {
  const { dir, start } = await machine();
  const tools =
    (described: string): AgentManagerOptions["tools"] =>
    () => ({
      handler: async () => ({ result: {} }),
      close: async () => undefined,
      described: async () => described,
    });
  const first = await start({ tools: tools("one") });
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  await first.agents.prompt(id, "hello", { fromUser: true });
  await vi.waitFor(() => expect(first.state(id)).toBe("idle"));
  await first.stop();
  const loads = (activity: ActivityLog) => lines(activity, id).filter((type) => type === "session_woken").length;

  const same = await start({ tools: tools("one") });
  await same.agents.goOn();
  await new Promise((r) => setTimeout(r, 100));
  await same.agents.sleepIdle(60_000);
  expect(loads(same.activity)).toBe(0);
  await same.stop();

  const changed = await start({ tools: tools("two") });
  await changed.agents.goOn();
  await changed.agents.prompt(id, "slowly", { fromUser: true });
  await changed.agents.sleepIdle(60_000);
  expect(changed.state(id)).toBe("running");
  expect(loads(changed.activity)).toBe(0);
  await vi.waitFor(() => expect(changed.state(id)).toBe("idle"), 5000);
  await changed.agents.sleepIdle(60_000);
  expect(changed.state(id)).toBe("idle");
  expect(loads(changed.activity)).toBe(1);
  await changed.agents.sleepIdle(60_000);
  expect(loads(changed.activity)).toBe(1);
});

test("what the agent asked is still open after a restart, and can be answered", async () => {
  const { dir, start } = await machine();
  const first = await start();
  await first.agents.goOn();
  const { id } = await first.agents.create(dir, { mode: "default" });
  await first.agents.prompt(id, "ask", { fromUser: true });
  await vi.waitFor(async () => expect((await first.chat(id)).at(-1)).toBe("question: open"));
  await first.stop();

  const second = await start();
  await second.agents.goOn();
  expect(second.agents.get(id)?.waiting).toMatchObject({ kind: "question", text: "Which database?" });
  const request = second.agents.get(id)?.waiting?.request;
  if (request?.kind !== "question") throw new Error("no question");
  second.agents.answerQuestion(id, request.requestId, { action: "accept", content: { db: "pg" } });
  await vi.waitFor(() => expect(second.state(id)).toBe("idle"));
  expect((await second.chat(id)).slice(1)).toEqual([
    'question: {"action":"accept","content":{"db":"pg"}}',
    'agent: answer: {"action":"accept","content":{"db":"pg"}}',
  ]);
  expect(lines(second.activity, id).filter((t) => t.startsWith("question"))).toEqual([
    "question_request",
    "question_answer",
  ]);
});

test("an agent that died while no server ran has crashed for the next one", async () => {
  const { dir, start } = await machine();
  const first = await start();
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  await first.agents.prompt(id, "crash", { fromUser: true });
  await first.stop();
  await new Promise((r) => setTimeout(r, 500));
  const second = await start();
  await second.agents.goOn();
  expect(second.state(id)).toBe("dead");
  expect(second.events).toContain("crashed");
  expect(lines(second.activity, id)).toContain("session_crashed");
  // It can be loaded again, in a new process.
  await second.agents.wake(id);
  expect(second.state(id)).toBe("idle");
});

/** A holder whose server is gone from one moment on: what it's still sent never gets there. */
function cutBefore(holder: HolderInterface, type: string): HolderInterface {
  return {
    attach: async (listener, lost) => {
      let gone = false;
      const attachment = await holder.attach((m: HolderMessage) => gone || listener(m), lost);
      return {
        ...attachment,
        send: (command) => {
          gone ||= command.type === type;
          if (!gone) attachment.send(command);
        },
        confirm: (session, n) => gone || attachment.confirm(session, n),
        detach: () => attachment.detach(),
      };
    },
  };
}

test("a prompt that was written down but never sent is sent by the next server, once", async () => {
  const { dir, holder, start } = await machine();
  const first = await start({}, cutBefore(holder, "prompt"));
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  await first.agents.prompt(id, "hello", { fromUser: true });
  await first.stop();
  for (let i = 0; i < 2; i++) {
    const next = await start();
    await next.agents.goOn();
    await vi.waitFor(() => expect(next.state(id)).toBe("idle"));
    expect(await next.chat(id)).toEqual(["user: hello", "agent: echo: hello"]);
    await next.stop();
  }
});

/** What `console.error` gets meanwhile, instead of the terminal. */
function errors() {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  onTestFinished(() => logged.mockRestore());
  return logged;
}
const noRoom = () => {
  throw new Error("no room for it");
};

test("something of an agent's that can't be handled is passed over, and its turn still ends", async () => {
  const { dir, start } = await machine();
  const logged = errors();
  const first = await start();
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  await first.agents.prompt(id, "slowly", { fromUser: true });
  await first.stop();
  const next = await start(({ record }) => ({
    // Each of the agent's words fails.
    record: (session, input) => (input.type === "chunk" ? noRoom() : record(session, input)),
  }));
  expect(next.taken).toEqual([id]);
  await next.agents.goOn();
  await vi.waitFor(() => expect(next.state(id)).toBe("idle"), 5_000);
  expect(logged).toHaveBeenCalledWith(expect.stringContaining("failed"), expect.any(Error));
  expect(lines(next.activity, id)).toContain("turn_end");
});

test("an event that can neither be handled nor written down is there for the next server", async () => {
  const { dir, start } = await machine();
  const logged = errors();
  const first = await start();
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  await first.agents.prompt(id, "slowly", { fromUser: true });
  await first.stop();
  // The turn's end fails once the turn is over, when nothing else keeps the event from being confirmed.
  const second = await start({
    record: (_session, input) => (input.type === "turn_telling" ? noRoom() : undefined),
    handling: (_session, _event, handle) => {
      handle();
      return false;
    },
  });
  await second.agents.goOn();
  await vi.waitFor(() => expect(second.state(id)).toBe("idle"), 5_000);
  expect(logged).toHaveBeenCalledWith(expect.stringContaining("failed"), expect.any(Error));
  await second.stop();
  const third = await start();
  expect(third.taken).toEqual([id]);
  await third.agents.goOn();
  await vi.waitFor(() => expect(third.state(id)).toBe("idle"), 5_000);
  expect(await third.chat(id)).toEqual(["user: slowly", `agent: ${slowly}`]);
  expect(third.events).toContain("turn_end");
});

test("sessions whose process can't be reached at the start stay as they were, until it can", async () => {
  const { dir, reach, start } = await machine();
  const logged = errors();
  const first = await start();
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  await first.agents.prompt(id, "slowly", { fromUser: true });
  await first.stop();
  const own = reach();
  vi.spyOn(own, "attach").mockRejectedValueOnce(new Error("no answer"));
  const second = await start({}, own);
  await second.agents.goOn();
  expect(logged).toHaveBeenCalledWith("agents:", "no answer");
  expect(second.agents.left()).toEqual([id]);
  expect(second.agents.get(id)).toMatchObject({ state: "running", offline: true });
  expect(second.events).toEqual([]);
  // Whoever looks at its chat has it attached to.
  await second.agents.open(id);
  expect(second.agents.left()).toEqual([]);
  await vi.waitFor(() => expect(second.state(id)).toBe("idle"), 5_000);
  expect(await second.chat(id)).toEqual(["user: slowly", `agent: ${slowly}`]);
  expect(second.events).not.toContain("cut_off");
});

test("a take-over that fails leaves nothing behind that goes by it", async () => {
  const { dir, start } = await machine();
  const logged = errors();
  const first = await start();
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  const other = await first.agents.create(dir);
  await first.agents.prompt(id, "hello", { fromUser: true });
  await first.stop();
  const second = await start({ holderAttached: vi.fn().mockImplementationOnce(noRoom) });
  await second.agents.goOn();
  expect(logged).toHaveBeenCalledWith("agents:", "no room for it");
  expect(second.events).toEqual([]);
  expect(second.agents.left().sort()).toEqual([id, other.id].sort());
  // It attaches anew for the next one.
  const { id: made } = await second.agents.create(dir);
  for (const session of [made, id]) {
    await second.agents.prompt(session, "again", { fromUser: true });
    await vi.waitFor(async () => expect((await second.chat(session)).at(-1)).toBe("agent: echo: again"));
  }
});

test("a turn ends for everyone even if what the usage limit did to it can't be written", async () => {
  const { dir, start } = await machine();
  const logged = errors();
  const { agents, registry, events, state } = await start({ resumeAfterLimit: () => true });
  await agents.goOn();
  const { id } = await agents.create(dir);
  const update = registry.update.bind(registry);
  vi.spyOn(registry, "update").mockImplementation((session, change) =>
    change.limit ? noRoom() : update(session, change),
  );
  await agents.prompt(id, "limit", { fromUser: true });
  await vi.waitFor(() => expect(state(id)).toBe("idle"));
  expect(events).toContain("turn_end");
  expect(logged).toHaveBeenCalledWith(expect.stringContaining("usage limit"), expect.any(Error));
});

test("a message sent into a turn still counts for its request when the next server hears that it was taken", async () => {
  const { dir, holder, start } = await machine();
  const first = await start({}, cutBefore(holder, "steer"));
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  await first.agents.prompt(id, "wait", { fromUser: true });
  const about = { request: "r1", title: "paint it" };
  void first.agents.steer(id, "now", { about, entry: "e1" }).catch(() => undefined);
  await vi.waitFor(() => expect(lines(first.activity, id)).toContain("steer_sent"));
  await first.stop();
  const second = await start();
  const events: AgentEvent[] = [];
  second.agents.on((e) => void events.push(e));
  await second.agents.goOn();
  await vi.waitFor(() => expect(second.state(id)).toBe("idle"));
  expect((await second.chat(id)).sort()).toEqual(["agent: steered: now", "user: now", "user: wait"]);
  expect(events.find((e) => e.type === "steered")).toEqual({ type: "steered", id, about });
});

test("a session that was still being made is closed, and one nobody loaded stays as it was", async () => {
  const { dir, holder, start } = await machine();
  const first = await start({}, cutBefore(holder, "set_mode"));
  await first.agents.goOn();
  void first.agents.create(dir, { mode: "plan" });
  await vi.waitFor(async () => expect(first.events).toContain("host_up"));
  await new Promise((r) => setTimeout(r, 300));
  await first.stop();
  const second = await start();
  expect(second.taken).toEqual([]);
  await second.agents.goOn();
  const { id } = await second.agents.create(dir);
  await second.agents.prompt(id, "open", { fromUser: true });
  await vi.waitFor(async () => expect((await second.chat(id)).at(-1)).toBe(`agent: ["${id}"]`));
});

test("agents are lost with the process they run in, and can be loaded in the next one", async () => {
  const { dir, start, restartHolder } = await machine();
  const first = await start();
  await first.agents.goOn();
  const { id } = await first.agents.create(dir);
  await first.agents.prompt(id, "wait", { fromUser: true });
  await restartHolder();
  await vi.waitFor(() => expect(first.events).toContain("cut_off"));
  expect(first.state(id)).not.toBe("running");
  expect(first.agents.goesOn(id)).toBe(false);
  await first.agents.wake(id);
  await first.agents.prompt(id, "again", { fromUser: true });
  await vi.waitFor(async () => expect((await first.chat(id)).at(-1)).toBe("agent: echo: again"));
});

test("what runs the agents is replaced only once none is at anything, and they go on in the new one", async () => {
  const { dir, start, restartHolder } = await machine();
  const handler = vi.fn(async ({ method, signal }: Parameters<ToolsHandler["handler"]>[0]) => {
    // As the real ones: open for as long as the session is loaded.
    if (method === "subscriptions/listen") await new Promise((r) => signal.addEventListener("abort", r));
    return { result: {} };
  });
  const { agents, state, chat, activity, events } = await start({
    tools: () => ({ handler, close: async () => undefined, described: async () => "one" }),
  });
  await agents.goOn();
  const [{ id }, { id: other }] = [await agents.create(dir), await agents.create(dir)];
  const end = vi.fn(restartHolder);
  await agents.prompt(id, "slowly", { fromUser: true });
  expect(agents.renewHolder(DEFAULT_HOST, Date.now(), end)).toBeUndefined();
  await vi.waitFor(() => expect(state(id)).toBe("idle"), 5000);

  const renewed = agents.renewHolder(DEFAULT_HOST, Date.now(), end);
  // Whoever writes in the middle of it waits for the new one.
  const written = agents.prompt(id, "during", { fromUser: true });
  expect(renewed?.lost).toEqual([]);
  await renewed?.renewed;
  await written;
  await vi.waitFor(async () => expect((await chat(id)).at(-1)).toBe("agent: echo: during"));
  await agents.prompt(other, "after", { fromUser: true });
  await vi.waitFor(async () => expect((await chat(other)).at(-1)).toBe("agent: echo: after"));
  expect(end).toHaveBeenCalledTimes(1);
  expect(handler.mock.calls.map(([call]) => call.method)).toContain("subscriptions/listen");
  expect(events).not.toContain("cut_off");
  expect(lines(activity, id)).not.toContain("session_crashed");
});

test("a wakeup set before an update came up is waited for, and one set since is lost and said to be", async () => {
  const { dir, start, restartHolder } = await machine();
  const { agents, state, chat, activity } = await start();
  await agents.goOn();
  const { id } = await agents.create(dir);
  const before = Date.now();
  await agents.prompt(id, "wake me in 600", { fromUser: true });
  await vi.waitFor(() => expect(state(id)).toBe("idle"));
  expect(agents.renewHolder(DEFAULT_HOST, Date.now() + 1000, restartHolder)).toBeUndefined();
  const at = activity.events(id).flatMap((e) => (e.type === "wakeup_set" ? [e.at] : []))[0];
  // Should this server end in the middle, the next one still finds it.
  const update = agents.renewHolder(DEFAULT_HOST, before, async () => {
    throw new Error("won't end");
  });
  expect(update?.lost).toEqual([{ id, at }]);
  await expect(update?.renewed).rejects.toThrow("won't end");
  expect(pendingWakeup(activity.events(id))).toBe(at);
  // The old one can be used again.
  await agents.prompt(id, "again", { fromUser: true });
  await vi.waitFor(async () => expect((await chat(id)).at(-1)).toBe("agent: echo: again"));
  expect(pendingWakeup(activity.events(id))).toBeUndefined();
});
