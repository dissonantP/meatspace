import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ActivityPage,
  AgentSession,
  AgentSessionList,
  type ChatItem,
  SessionEvent,
  type SkillOverrides,
} from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { afterEach, expect, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import { createApp } from "../app";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { InboxStore } from "../chain/inbox";
import { RoleStore } from "../roles/store";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { idleCompactMinTokens, sessionMeta } from "./cli/claude";
import { turnCutOffByRestart } from "./history";
import { AgentManager } from "./manager";
import { rebuild } from "./rebuild";
import { Registry } from "./registry";
import { fakeAgentCommand } from "./testing/fake";

// End to end through the HTTP API, against the fake ACP agent (one small process at a time).

/** So a call of our tools isn't given up by Claude Code while the server still works on it. */
const TOOL_TIMES = {
  MCP_TOOL_TIMEOUT: "86400000",
  CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0",
  CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: "0",
};

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);

type Server = ReturnType<typeof makeServer>;
const running: AgentManager[] = [];
afterEach(async () => {
  for (const agents of running.splice(0)) await agents.close();
});

/** A server; pass the dirs of an earlier one to simulate a restart, and `now` for a fake clock. */
function makeServer(
  dirs = { config: tmp(), transcripts: tmp(), projects: tmp() },
  now?: () => number,
  skillOverrides?: () => SkillOverrides,
  autonomousGraceMs?: number,
  notices?: (id: string) => Promise<string>,
) {
  const roles = new RoleStore(join(dirs.config, "claude", "agents"), dirs.config);
  const activity = new ActivityLog(dirs.config);
  const agents = new AgentManager({
    registry: new Registry(dirs.config),
    roles,
    roots: [dirs.projects],
    command: fakeAgentCommand(dirs.transcripts),
    record: activity.record,
    history: (id) => activity.events(id),
    now,
    skillOverrides,
    autonomousGraceMs,
    notices,
  });
  const app = createApp({
    auth,
    agents,
    roles,
    inbox: new InboxStore(dirs.config),
    activity,
    terminals: new FakeTerminalBackend(),
  });
  const call = async (path: string, init: RequestInit = {}) =>
    app.request(`/api/agents${path}`, { ...init, headers: { cookie, ...init.headers } });
  const post = (path: string, body?: unknown) =>
    call(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  running.push(agents);
  return { dirs, agents, roles, activity, app, call, post };
}

function tmp() {
  return mkdtempSync(join(tmpdir(), "meatspace-agents-"));
}

function project(server: Server) {
  const dir = join(server.dirs.projects, `p${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir);
  return dir;
}

async function createSession(server: Server): Promise<AgentSession> {
  const res = await server.post("/sessions", { cwd: project(server) });
  expect(res.status).toBe(201);
  return AgentSession.parse(await res.json());
}

/** Reads a session's event stream and keeps the browser's view of it. */
async function watch(server: Server, id: string, lastEventId?: string, asQuery = false) {
  const res = await server.call(
    asQuery && lastEventId
      ? `/sessions/${id}/events?lastEventId=${encodeURIComponent(lastEventId)}`
      : `/sessions/${id}/events`,
    { headers: lastEventId && !asQuery ? { "last-event-id": lastEventId } : {} },
  );
  expect(res.status).toBe(200);
  const body = res.body;
  if (!body) throw new Error("no body");
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  const events: { id?: string; event: SessionEvent }[] = [];
  const view = {
    items: [] as { history: boolean; item: ChatItem }[],
    session: undefined as AgentSession | undefined,
    commands: [] as string[],
  };
  let buffer = "";

  const apply = (event: SessionEvent) => {
    if (event.type === "reset") view.items = [];
    if (event.type === "item") view.items[event.index] = { history: event.history, item: event.item };
    if (event.type === "session") view.session = event.session;
    if (event.type === "commands") view.commands = event.commands.map((c) => c.name);
  };

  /** Reads events until `done(view)` holds. */
  async function until(done: (v: typeof view) => boolean) {
    while (!done(view)) {
      const { value, done: ended } = await reader.read();
      if (ended) throw new Error("stream ended");
      buffer += value;
      let end = buffer.indexOf("\n\n");
      while (end >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const field = (name: string) =>
          block
            .split("\n")
            .find((l) => l.startsWith(`${name}:`))
            ?.slice(name.length + 1)
            .trim();
        const data = field("data");
        if (data) {
          const event = SessionEvent.parse(JSON.parse(data));
          events.push({ id: field("id"), event });
          apply(event);
        }
        end = buffer.indexOf("\n\n");
      }
    }
    return view;
  }

  return { view, events, until, close: () => reader.cancel() };
}

const texts = (v: { items: { item: ChatItem }[] }) =>
  v.items.map(({ item }) =>
    item.kind === "message"
      ? `${item.role}: ${item.content.map((b) => (b.type === "text" ? b.text : "")).join("")}`
      : item.kind,
  );
const idle = (v: { session?: AgentSession }) => v.session?.state === "idle";

test("API needs a session cookie", async () => {
  const { app } = makeServer();
  expect((await app.request("/api/agents/sessions")).status).toBe(401);
});

test("working folders must be under the allowed root", async () => {
  const server = makeServer();
  expect((await server.post("/sessions", { cwd: tmp() })).status).toBe(400);
  expect((await server.post("/sessions", { cwd: join(server.dirs.projects, "missing") })).status).toBe(400);
  expect((await server.post("/sessions", {})).status).toBe(400);
});

test("chat: stream, permission round trip, cancel, crash, then reload with replay", async () => {
  const server = makeServer();
  const session = await createSession(server);
  expect((await server.call("/sessions").then((r) => r.json() as Promise<AgentSession[]>)).map((s) => s.id)).toEqual([
    session.id,
  ]);

  const chat = await watch(server, session.id);
  await chat.until(idle);

  // A prompt streams back, merged into one message.
  expect((await server.post(`/sessions/${session.id}/prompt`, { text: "hello" })).status).toBe(202);
  await chat.until((v) => texts(v).includes("agent: echo: hello") && idle(v));
  expect(texts(chat.view)).toEqual(["user: hello", "agent: echo: hello"]);

  // Of two prompts sent at once, only one starts a turn. They wait, so the first can't end before the second arrives.
  const both = await Promise.all([1, 2].map(() => server.post(`/sessions/${session.id}/prompt`, { text: "wait" })));
  expect(both.map((r) => r.status).sort()).toEqual([202, 409]);
  await chat.until((v) => v.session?.state === "running");
  await server.post(`/sessions/${session.id}/cancel`);
  await chat.until(idle);

  // A permission request waits for the user, and shows up again for a browser that connects later.
  await server.post(`/sessions/${session.id}/prompt`, { text: "tool" });
  await chat.until((v) => v.items.some(({ item }) => item.kind === "permission"));
  expect((await server.post(`/sessions/${session.id}/prompt`, { text: "again" })).status).toBe(409);
  const late = await watch(server, session.id);
  const pending = (await late.until((v) => v.items.some(({ item }) => item.kind === "permission"))).items.find(
    ({ item }) => item.kind === "permission",
  )?.item;
  if (pending?.kind !== "permission") throw new Error("no permission");
  expect((await chat.until((v) => v.session?.waiting !== undefined)).session?.waiting?.kind).toBe("permission");
  expect(pending.outcome).toBeUndefined();
  expect(pending.options.map((o) => o.optionId)).toEqual(["allow", "reject"]);
  await late.close();

  expect(
    (await server.post(`/sessions/${session.id}/permissions/${pending.requestId}`, { optionId: "nope" })).status,
  ).toBe(409);
  const answer = await server.post(`/sessions/${session.id}/permissions/${pending.requestId}`, { optionId: "allow" });
  expect(answer.status).toBe(204);
  await chat.until((v) => texts(v).includes("agent: permission: allow") && idle(v));
  const tool = chat.view.items.find(({ item }) => item.kind === "tool_call")?.item;
  expect(tool?.kind === "tool_call" && tool.toolCall.status).toBe("completed");
  expect(chat.view.items.find(({ item }) => item.kind === "permission")?.item).toMatchObject({
    outcome: { outcome: "selected", optionId: "allow" },
  });

  // Cancelling a turn resolves its waiting permission request as cancelled.
  await server.post(`/sessions/${session.id}/prompt`, { text: "tool" });
  await chat.until((v) => v.items.filter(({ item }) => item.kind === "permission").length === 2);
  expect((await server.post(`/sessions/${session.id}/cancel`)).status).toBe(204);
  await chat.until((v) => texts(v).includes("agent: permission: cancelled") && idle(v));
  expect(chat.view.items.filter(({ item }) => item.kind === "permission").at(-1)?.item).toMatchObject({
    outcome: { outcome: "cancelled" },
  });

  // A reconnect in the same epoch gets only what it missed.
  const lastId = chat.events.at(-1)?.id;
  await server.post(`/sessions/${session.id}/prompt`, { text: "more" });
  await chat.until((v) => texts(v).includes("agent: echo: more") && idle(v));
  const resumed = await watch(server, session.id, lastId);
  await resumed.until((v) => texts(v).includes("agent: echo: more"));
  expect(resumed.events.some((e) => e.event.type === "reset")).toBe(false);
  await resumed.close();
  // A browser that kept the chat asks with `?lastEventId=`, since a new EventSource can't send the header.
  const byQuery = await watch(server, session.id, lastId, true);
  await byQuery.until((v) => texts(v).includes("agent: echo: more"));
  expect(byQuery.events.some((e) => e.event.type === "reset")).toBe(false);
  await byQuery.close();

  // A turn that's cancelled before any output.
  await server.post(`/sessions/${session.id}/prompt`, { text: "wait" });
  await chat.until((v) => v.session?.state === "running");
  await server.post(`/sessions/${session.id}/cancel`);
  await chat.until(idle);

  // The process dies: the session is dead, with an error.
  await server.post(`/sessions/${session.id}/prompt`, { text: "crash" });
  await chat.until((v) => v.session?.state === "dead");
  expect(chat.view.session?.error).toMatch(/exited|connection closed/);
  await chat.close();
  const listed = (await server.call("/sessions").then((r) => r.json() as Promise<AgentSession[]>))[0];
  expect(listed?.state).toBe("dead");
  await vi.waitFor(async () => {
    const [dead] = (await server.call("/sessions").then((r) => r.json())) as AgentSession[];
    expect(dead?.crash).toEqual({ at: expect.any(String), exitCode: 1 });
  });

  // Reopening shows it crashed, from its log; a wake restarts the process and replays the history as a new epoch.
  const reopened = await watch(server, session.id, lastId);
  await reopened.until((v) => v.session?.state === "dead" && texts(v).includes("user: crash"));
  expect((await server.post(`/sessions/${session.id}/wake`)).status).toBe(200);
  const replay = await reopened.until((v) => texts(v).includes("user: crash") && idle(v));
  expect(reopened.events[0]?.event.type).toBe("reset");
  expect(texts(replay).slice(0, 2)).toEqual(["user: hello", "agent: echo: hello"]);
  // Prompts of turns that ended with no output stay separate messages.
  expect(texts(replay).slice(-2)).toEqual(["user: wait", "user: crash"]);
  expect(replay.items.every((i) => i.history)).toBe(true);
  expect(replay.session?.error).toBeUndefined();
  // The transcript has no permission requests: they come back from the log, each after its tool call.
  const requests = replay.items.flatMap(({ item }, i) =>
    item.kind === "permission" ? [{ outcome: item.outcome, after: replay.items[i - 1]?.item.kind }] : [],
  );
  expect(requests).toEqual([
    { outcome: { outcome: "selected", optionId: "allow" }, after: "tool_call" },
    { outcome: { outcome: "cancelled" }, after: "tool_call" },
  ]);

  // And the chat continues.
  await server.post(`/sessions/${session.id}/prompt`, { text: "back" });
  await reopened.until((v) => texts(v).includes("agent: echo: back") && idle(v));
  expect(reopened.view.items.at(-1)?.history).toBe(false);
  await reopened.close();
});

test("after a restart nothing runs until a session is opened, which replays it", async () => {
  const first = makeServer();
  const session = await createSession(first);
  const chat = await watch(first, session.id);
  await first.post(`/sessions/${session.id}/prompt`, { text: "hello" });
  await chat.until((v) => texts(v).includes("agent: echo: hello") && idle(v));
  await chat.close();
  await first.agents.close();

  const second = makeServer(first.dirs);
  // The modes and models it last offered show while it isn't loaded; when it was last prompted is kept.
  expect(await second.call("/sessions").then((r) => r.json() as Promise<AgentSession[]>)).toEqual([
    { ...session, state: "idle", lastPromptAt: expect.any(String) },
  ]);
  expect((await second.post(`/sessions/${session.id}/cancel`)).status).toBe(409);

  // Concurrent opens share one load.
  const [a, b] = await Promise.all([second.agents.open(session.id), second.agents.open(session.id)]);
  expect(a).toBe(b);
  const replay = await watch(second, session.id);
  expect(texts(await replay.until((v) => texts(v).length === 2))).toEqual(["user: hello", "agent: echo: hello"]);
  await replay.close();
});

test("questions: a form round trip with checked answers, decline, and cancel", async () => {
  const server = makeServer();
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await chat.until(idle);
  const questions = (v: typeof chat.view) => v.items.flatMap(({ item }) => (item.kind === "question" ? [item] : []));
  const ask = async (n: number) => {
    await server.post(`/sessions/${session.id}/prompt`, { text: "ask" });
    const q = questions(await chat.until((v) => questions(v).length === n)).at(-1);
    if (!q) throw new Error("no question");
    return { q, answer: (body: unknown) => server.post(`/sessions/${session.id}/questions/${q.requestId}`, body) };
  };

  const listed = async () =>
    AgentSessionList.parse(await (await server.call("/sessions")).json()).find((s) => s.id === session.id);
  expect((await listed())?.waiting).toBeUndefined();
  const first = await ask(1);
  // The sessions list and the stream mark it as waiting on the user until it's answered.
  // It carries the question itself, so it can be answered away from the chat (Home).
  expect((await listed())?.waiting).toEqual({
    kind: "question",
    text: "Which database?",
    since: expect.any(String),
    request: expect.objectContaining({ kind: "question", message: "Which database?" }),
  });
  await chat.until((v) => v.session?.waiting?.text === "Which database?");
  expect(first.q).toMatchObject({ message: "Which database?", requestedSchema: { required: ["db"] } });
  expect(first.q.outcome).toBeUndefined();
  // The question shows up again for a browser that connects later.
  const late = await watch(server, session.id);
  expect(questions(await late.until((v) => questions(v).length === 1))[0]?.outcome).toBeUndefined();
  await late.close();

  // Answers that don't fit the schema are refused, and the question stays open.
  for (const content of [
    {},
    { db: "mysql" },
    { db: "pg", extras: ["memcached"] },
    { db: "pg", extra: 1 },
    { db: "pg", note: "x".repeat(21) },
  ])
    expect((await first.answer({ action: "accept", content })).status).toBe(400);
  expect((await first.answer({ action: "maybe" })).status).toBe(400);
  expect((await server.post(`/sessions/${session.id}/questions/nope`, { action: "decline" })).status).toBe(409);

  const content = { db: "sqlite", extras: ["redis"], note: "hi" };
  expect((await first.answer({ action: "accept", content })).status).toBe(204);
  await chat.until((v) => texts(v).some((t) => t.startsWith("agent: answer:")) && idle(v));
  expect(texts(chat.view).at(-1)).toBe(`agent: answer: ${JSON.stringify({ action: "accept", content })}`);
  expect(questions(chat.view)[0]?.outcome).toEqual({ action: "accept", content });
  expect((await listed())?.waiting).toBeUndefined();
  expect(chat.view.session?.waiting).toBeUndefined();
  // Answering twice is refused.
  expect((await first.answer({ action: "decline" })).status).toBe(409);

  const second = await ask(2);
  expect((await second.answer({ action: "decline" })).status).toBe(204);
  await chat.until((v) => texts(v).at(-1) === 'agent: answer: {"action":"decline"}' && idle(v));

  // Cancelling the turn cancels its question.
  const third = await ask(3);
  expect((await server.post(`/sessions/${session.id}/cancel`)).status).toBe(204);
  await chat.until((v) => texts(v).at(-1) === 'agent: answer: {"action":"cancel"}' && idle(v));
  expect(questions(chat.view)[2]?.outcome).toEqual({ action: "cancel" });
  expect((await third.answer({ action: "accept", content: { db: "pg" } })).status).toBe(409);

  await chat.close();
});

test("slash commands: listed, updated, run as a prompt, and back after a reload", async () => {
  const server = makeServer();
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await chat.until((v) => v.commands.length > 0);
  expect(chat.view.commands).toEqual(["review", "plan"]);
  const listed = await server.call(`/sessions/${session.id}/commands`).then((r) => r.json());
  expect(listed).toEqual([
    { name: "review", description: "Review the code", input: { hint: "what to review" } },
    { name: "plan", description: "Make a plan" },
  ]);

  // The list follows the agent's updates.
  await server.post(`/sessions/${session.id}/prompt`, { text: "more commands" });
  await chat.until((v) => v.commands.includes("extra") && idle(v));

  // Running one sends `/name args` as a prompt.
  expect((await server.post(`/sessions/${session.id}/commands/review`, { args: " the login " })).status).toBe(202);
  await chat.until((v) => texts(v).includes("agent: echo: /review the login") && idle(v));
  expect((await server.post(`/sessions/${session.id}/commands/plan`, {})).status).toBe(202);
  await chat.until((v) => texts(v).includes("agent: echo: /plan") && idle(v));
  expect((await server.post(`/sessions/${session.id}/commands/nope`, {})).status).toBe(404);
  await chat.close();

  // A fresh browser gets the current list.
  const late = await watch(server, session.id);
  expect((await late.until((v) => v.commands.length > 0)).commands).toEqual(["review", "plan", "extra"]);
  await late.close();

  // Not loaded: no list to run from, but the chat shows the commands it last had.
  await server.agents.close();
  const restarted = makeServer(server.dirs);
  expect((await restarted.call(`/sessions/${session.id}/commands`)).status).toBe(409);
  const reopened = await watch(restarted, session.id);
  expect((await reopened.until((v) => v.commands.length > 0)).commands).toEqual(["review", "plan", "extra"]);
  await reopened.close();
});

test("permission modes: auto by default, switched, changed by the agent, and kept on reload", async () => {
  const server = makeServer();
  const put = (id: string, body: unknown) =>
    server.call(`/sessions/${id}/mode`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const current = async (id: string) =>
    ((await server.call(`/sessions/${id}/mode`).then((r) => r.json())) as { currentModeId: string }).currentModeId;

  // The fake agent starts sessions in `acceptEdits`; ours start in `auto` unless asked otherwise.
  const session = await createSession(server);
  expect(session.modes?.currentModeId).toBe("auto");
  expect(session.modes?.availableModes.map((m) => m.id)).toContain("plan");
  const planned = AgentSession.parse(
    await (await server.post("/sessions", { cwd: project(server), mode: "plan" })).json(),
  );
  expect(planned.modes?.currentModeId).toBe("plan");
  // A mode the agent doesn't offer or refuses: the session falls back to `default`, not the
  // agent's own, and the chat says why.
  for (const mode of ["yolo", "broken"]) {
    const odd = AgentSession.parse(await (await server.post("/sessions", { cwd: project(server), mode })).json());
    expect(odd.modes?.currentModeId).toBe("default");
    const oddChat = await watch(server, odd.id);
    await oddChat.until((v) => v.items.some(({ item }) => item.kind === "error"));
    await oddChat.close();
  }

  const chat = await watch(server, session.id);
  await chat.until(idle);
  expect((await put(session.id, { modeId: "acceptEdits" })).status).toBe(204);
  await chat.until((v) => v.session?.modes?.currentModeId === "acceptEdits");
  expect(await current(session.id)).toBe("acceptEdits");

  // Refused: not offered, rejected by the agent, or malformed. The mode stays.
  expect((await put(session.id, { modeId: "yolo" })).status).toBe(400);
  expect((await put(session.id, { modeId: "broken" })).status).toBe(400);
  expect((await put(session.id, {})).status).toBe(400);
  expect((await put("nope", { modeId: "plan" })).status).toBe(404);
  expect(await current(session.id)).toBe("acceptEdits");

  // The agent changes its mode itself.
  await put(session.id, { modeId: "plan" });
  await server.post(`/sessions/${session.id}/prompt`, { text: "leave plan" });
  await chat.until((v) => v.session?.modes?.currentModeId === "default" && idle(v));
  await chat.close();

  // A reload puts back each session's last mode (the agent itself would start it in acceptEdits),
  // including one it started in without being switched.
  await put(session.id, { modeId: "plan" });
  const unswitched = AgentSession.parse(
    await (await server.post("/sessions", { cwd: project(server), mode: "acceptEdits" })).json(),
  );
  await server.agents.close();
  const restarted = makeServer(server.dirs);
  expect((await restarted.call(`/sessions/${session.id}/mode`)).status).toBe(409);
  for (const [id, mode] of [
    [session.id, "plan"],
    [unswitched.id, "acceptEdits"],
  ] as const) {
    const reopened = await watch(restarted, id);
    expect((await reopened.until((v) => !!v.session?.modes)).session?.modes?.currentModeId).toBe(mode);
    await reopened.close();
  }
});

test("models: offered on the session, switched, refused if not offered, and kept on reload", async () => {
  const server = makeServer();
  const put = (id: string, body: unknown) =>
    server.call(`/sessions/${id}/model`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const session = await createSession(server);
  expect(session.model?.current).toBe("default");
  expect(session.model?.options.map((o) => o.value)).toEqual(["default", "opus", "sonnet", "haiku"]);

  const chat = await watch(server, session.id);
  await chat.until(idle);
  expect((await put(session.id, { value: "haiku" })).status).toBe(204);
  await chat.until((v) => v.session?.model?.current === "haiku");
  expect((await put(session.id, { value: "gpt" })).status).toBe(400);
  expect((await put(session.id, {})).status).toBe(400);
  // The agent switches model itself (a /model inside it): shown, and kept on reload too.
  await server.post(`/sessions/${session.id}/prompt`, { text: "use sonnet" });
  await chat.until((v) => v.session?.model?.current === "sonnet" && idle(v));
  await chat.close();

  await server.agents.close();
  const restarted = makeServer(server.dirs);
  const reopened = await watch(restarted, session.id);
  expect((await reopened.until((v) => !!v.session?.model)).session?.model?.current).toBe("sonnet");
  await reopened.close();
});

test("the context window usage the agent reports shows in the session and is kept across a restart", async () => {
  const server = makeServer();
  const session = await createSession(server);
  expect(session.context).toBeUndefined();
  const chat = await watch(server, session.id);
  await chat.until(idle);
  await server.post(`/sessions/${session.id}/prompt`, { text: "usage" });
  await chat.until((v) => v.session?.context?.used === 31000 && idle(v));
  await chat.close();

  await server.agents.close();
  const restarted = makeServer(server.dirs);
  const reopened = await watch(restarted, session.id);
  expect((await reopened.until((v) => !!v.session)).session?.context).toEqual({ used: 31000, size: 200000 });
  await reopened.close();
});

test("an agent the kernel kills (out of memory) is a crash like any other: the server goes on, and a wake brings it back", async () => {
  const server = makeServer();
  const [killed, other] = [await createSession(server), await createSession(server)];
  await server.post(`/sessions/${killed.id}/prompt`, { text: "killed" });
  const list = async () => (await server.call("/sessions").then((r) => r.json())) as AgentSession[];
  await vi.waitFor(async () => {
    // They share the process that was killed.
    for (const { state, crash } of await list())
      expect({ state, crash }).toEqual({ state: "dead", crash: { at: expect.any(String), signal: "SIGKILL" } });
  });
  expect(server.activity.events(killed.id).map((e) => e.type)).toContain("session_crashed");

  for (const { id } of [killed, other]) {
    expect((await server.post(`/sessions/${id}/wake`)).status).toBeLessThan(300);
    const chat = await watch(server, id);
    await chat.until(idle);
    await server.post(`/sessions/${id}/prompt`, { text: "back" });
    await chat.until((v) => texts(v).includes("agent: echo: back") && idle(v));
    await chat.close();
  }
});

test("one session's own process killed, in a turn or between two: only that one crashes, and a wake brings it back", async () => {
  const server = makeServer();
  const [killed, other] = [await createSession(server), await createSession(server)];
  const states = async () =>
    Object.fromEntries(
      ((await server.call("/sessions").then((r) => r.json())) as AgentSession[]).map(({ id, state }) => [id, state]),
    );
  const say = async (id: string, text: string) => {
    const ends = () =>
      server.activity.events(id).filter((e) => e.type === "turn_end" || e.type === "session_crashed").length;
    const before = ends();
    expect((await server.post(`/sessions/${id}/prompt`, { text })).status).toBe(202);
    await vi.waitFor(() => expect(ends()).toBe(before + 1));
  };
  const crashedAndWoken = async () => {
    expect(await states()).toEqual({ [killed.id]: "dead", [other.id]: "idle" });
    expect((await server.post(`/sessions/${killed.id}/wake`)).status).toBe(200);
    expect(await states()).toEqual({ [killed.id]: "idle", [other.id]: "idle" });
  };
  await say(killed.id, "cli killed");
  await crashedAndWoken();
  // Nothing tells of one that died while idle, until the next prompt.
  await say(killed.id, "cli killed after");
  await say(killed.id, "anyone there?");
  await crashedAndWoken();
  await say(killed.id, "back");
  await say(other.id, "still here");
  const crashes = server.activity.events(killed.id).filter((e) => e.type === "session_crashed");
  expect(crashes).toHaveLength(2);
});

test("activity log: every kind of event, per session and merged, kept across a crash and a restart", async () => {
  const server = makeServer();
  const activity = async (path: string, srv = server) => {
    const res = await srv.app.request(`/api/activity${path}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return ActivityPage.parse(await res.json());
  };
  // Without errors: when the agent crashes, whether the turn also fails first is a race.
  const summary = (page: ActivityPage) =>
    page.events.flatMap((e) => {
      // That a turn's end is being told, and was, follows each end.
      if (e.type === "error" || e.type === "turn_telling" || e.type === "turn_told") return [];
      const { v: _, ts: __, sessionId: ___, seq: ____, pos: _____, ...rest } = e;
      return [rest];
    });

  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await chat.until(idle);
  const turn = async (text: string, done: (v: typeof chat.view) => boolean = idle) => {
    await server.post(`/sessions/${session.id}/prompt`, { text });
    return chat.until(done);
  };
  await turn("hello", (v) => texts(v).includes("agent: echo: hello") && idle(v));

  const pending = <K extends "permission" | "question">(kind: K) =>
    chat
      .until((v) => v.items.some(({ item }) => item.kind === kind && !item.outcome))
      .then(
        (v) =>
          v.items.map(({ item }) => item).find((i) => i.kind === kind && !i.outcome) as Extract<ChatItem, { kind: K }>,
      );
  await server.post(`/sessions/${session.id}/prompt`, { text: "tool" });
  const permission = await pending("permission");
  await server.post(`/sessions/${session.id}/permissions/${permission.requestId}`, { optionId: "allow" });
  await chat.until((v) => texts(v).includes("agent: permission: allow") && idle(v));
  await server.post(`/sessions/${session.id}/prompt`, { text: "ask" });
  const question = await pending("question");
  await server.post(`/sessions/${session.id}/questions/${question.requestId}`, {
    action: "accept",
    content: { db: "pg" },
  });
  await chat.until((v) => texts(v).some((t) => t.startsWith("agent: answer:")) && idle(v));
  await server.call(`/sessions/${session.id}/mode`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ modeId: "plan" }),
  });
  await turn("leave plan", (v) => v.session?.modes?.currentModeId === "default" && idle(v));
  await turn("crash", (v) => v.session?.state === "dead");
  await chat.close();

  // Reopening replays the transcript, which isn't logged again.
  const reopened = await watch(server, session.id);
  await server.agents.open(session.id);
  await reopened.close();

  const log = await activity(`/sessions/${session.id}`);
  expect(log.events.map((e) => e.seq)).toEqual(log.events.map((_, i) => i + 1));
  const toolCallId = permission.toolCall.toolCallId;
  const command = expect.any(String);
  expect(summary(log)).toEqual([
    { type: "session_created", cwd: session.cwd },
    { type: "mode_change", modeId: "auto", by: "client" },
    { type: "prompt", text: "hello", answersUser: true, wrote: "hello", fromUser: true, update: true, command },
    { type: "message", role: "agent", text: "echo: hello" },
    { type: "turn_end", stopReason: "end_turn" },
    { type: "prompt", text: "tool", answersUser: true, wrote: "tool", fromUser: true, update: true, command },
    { type: "tool_call", toolCallId, title: "Run ls", kind: "execute", status: "pending" },
    {
      type: "permission_request",
      requestId: permission.requestId,
      toolCallId,
      title: "Run ls",
      options: [
        { optionId: "allow", name: "Allow" },
        { optionId: "reject", name: "Reject" },
      ],
    },
    { type: "permission_answer", requestId: permission.requestId, optionId: "allow" },
    { type: "tool_call", toolCallId, status: "completed" },
    { type: "message", role: "agent", text: "permission: allow" },
    { type: "turn_end", stopReason: "end_turn" },
    { type: "prompt", text: "ask", answersUser: true, wrote: "ask", fromUser: true, update: true, command },
    {
      type: "question_request",
      requestId: question.requestId,
      message: "Which database?",
      requestedSchema: question.requestedSchema,
    },
    { type: "question_answer", requestId: question.requestId, action: "accept", content: '{"db":"pg"}' },
    { type: "message", role: "agent", text: 'answer: {"action":"accept","content":{"db":"pg"}}' },
    { type: "turn_end", stopReason: "end_turn" },
    { type: "mode_change", modeId: "plan", by: "client" },
    {
      type: "prompt",
      text: "leave plan",
      answersUser: true,
      wrote: "leave plan",
      fromUser: true,
      update: true,
      command,
    },
    { type: "mode_change", modeId: "default", by: "agent" },
    { type: "message", role: "agent", text: "ok" },
    { type: "turn_end", stopReason: "end_turn" },
    { type: "prompt", text: "crash", answersUser: true, wrote: "crash", fromUser: true, update: true, command },
    { type: "session_crashed", reason: expect.stringMatching(/exited|connection closed/) },
    { type: "session_loaded" },
    { type: "mode_change", modeId: "default", by: "client" },
  ]);

  // Paging by seq.
  const page = await activity(`/sessions/${session.id}?after=2&limit=3`);
  expect(page.events.map((e) => e.seq)).toEqual([3, 4, 5]);
  expect(page.next).toBe(5);

  // After a restart the log is still there, and new events carry on from it.
  await server.agents.close();
  const restarted = makeServer(server.dirs);
  const other = await createSession(restarted);
  const feed = await activity("?limit=2", restarted);
  expect(feed.events.map((e) => [e.sessionId, e.seq])).toEqual([
    [session.id, 1],
    [session.id, 2],
  ]);
  const rest = await activity(`?after=${feed.next}`, restarted);
  // The close logged that it was stopping.
  expect(rest.events).toHaveLength(log.events.length - 2 + 2 + 1);
  expect(rest.events.slice(-2).map((e) => [e.sessionId, e.type])).toEqual([
    [other.id, "session_created"],
    [other.id, "mode_change"],
  ]);
  expect((await activity(`?after=${rest.next}`, restarted)).events).toEqual([]);
  const again = await watch(restarted, session.id);
  await restarted.agents.open(session.id);
  await again.close();
  expect((await activity(`/sessions/${session.id}?after=${log.next}`, restarted)).events.map((e) => e.seq)).toEqual([
    log.events.length + 1,
    log.events.length + 2,
    log.events.length + 3,
  ]);

  // The latest page opens on the newest events.
  const tail = await activity(`/sessions/${session.id}?limit=1&latest=true`, restarted);
  expect(tail.events.map((e) => e.seq)).toEqual([log.events.length + 3]);
  expect((await activity("?limit=1&latest=true", restarted)).events.map((e) => e.seq)).toEqual([log.events.length + 3]);

  // Errors in a chat are logged too.
  const odd = AgentSession.parse(
    await (await restarted.post("/sessions", { cwd: project(restarted), mode: "yolo" })).json(),
  );
  expect((await activity(`/sessions/${odd.id}`, restarted)).events).toContainEqual(
    expect.objectContaining({ type: "error", message: expect.stringMatching(/yolo/) }),
  );

  // Bad queries and unknown sessions.
  const status = (path: string) => restarted.app.request(`/api/activity${path}`, { headers: { cookie } });
  expect((await status("?after=nope")).status).toBe(400);
  expect((await status("?limit=0")).status).toBe(400);
  expect((await status("?latest=yes")).status).toBe(400);
  expect((await status(`/sessions/${session.id}?after=-1`)).status).toBe(400);
  expect((await status("/sessions/nope")).status).toBe(404);
  expect((await status("/sessions/..%2Fsessions")).status).toBe(404);
  expect((await restarted.app.request("/api/activity")).status).toBe(401);
});

test("unknown sessions are 404", async () => {
  const server = makeServer();
  expect((await server.call("/sessions/nope/events")).status).toBe(404);
  expect((await server.post("/sessions/nope/prompt", { text: "x" })).status).toBe(404);
});

test("sessions start from a role, each its own instance, and keep its settings across a restart", async () => {
  const server = makeServer();
  const role = server.roles.create({
    id: "reviewer",
    name: "Reviewer",
    description: "Reviews code",
    model: "sonnet",
    tools: ["Read", "Grep"],
    prompt: "You review code.",
  });
  const cwd = project(server);
  const start = () => server.post("/sessions", { cwd, role: "reviewer" });
  const responses = await Promise.all([start(), start()]);
  expect(responses.map((r) => r.status)).toEqual([201, 201]);
  const [a, b] = await Promise.all(responses.map(async (r) => AgentSession.parse(await r.json())));
  if (!a || !b) throw new Error("no sessions");
  expect(a.id).not.toBe(b.id);
  expect(a.role).toEqual({ id: "reviewer", version: role.version });
  expect(server.activity.read(a.id, 0, 1).events[0]).toMatchObject({
    type: "session_created",
    role: { id: "reviewer", version: role.version },
  });
  expect(a.title).toBe(`Reviewer · ${cwd.split("/").at(-1)}`);

  const expected = {
    model: "sonnet",
    mode: "auto",
    meta: {
      claudeCode: {
        options: {
          env: { MEATSPACE: "1", MEATSTICK: "1", CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: "400000", ...TOOL_TIMES },
          agent: "reviewer",
          agents: {
            reviewer: {
              description: "Reviews code",
              prompt: "You review code.",
              tools: ["Read", "Grep"],
              model: "sonnet",
            },
          },
        },
      },
    },
  };
  const setup = async (s: Server, id: string) => {
    const chat = await watch(s, id);
    await chat.until(idle);
    await s.post(`/sessions/${id}/prompt`, { text: "role" });
    const reply = (await chat.until((v) => texts(v).length === 2 && idle(v))).items[1]?.item;
    await chat.close();
    if (reply?.kind !== "message" || reply.content[0]?.type !== "text") throw new Error("no reply");
    return JSON.parse(reply.content[0].text);
  };
  expect(await setup(server, a.id)).toEqual(expected);

  // Editing the role doesn't change sessions already started from it.
  server.roles.update("reviewer", role.version, { ...role, model: "haiku", prompt: "Changed." });
  await server.agents.close();
  const restarted = makeServer(server.dirs);
  expect(await setup(restarted, a.id)).toEqual(expected);
  expect((await restarted.call("/sessions").then((r) => r.json() as Promise<AgentSession[]>))[0]?.role).toEqual(a.role);

  // A session without a role gets no role settings, but still knows it runs in Meatspace.
  const plain = await createSession(restarted);
  expect(plain.role).toBeUndefined();
  expect(await setup(restarted, plain.id)).toEqual({
    meta: {
      claudeCode: {
        options: {
          env: { MEATSPACE: "1", MEATSTICK: "1", CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: "400000", ...TOOL_TIMES },
        },
      },
    },
    mode: "auto",
    model: "default",
  });
});

test("skill overrides go to every session as flag settings, again when it is loaded", async () => {
  let overrides: SkillOverrides = { "hc-sessions": "off" };
  const server = makeServer(undefined, undefined, () => overrides);
  const session = await createSession(server);
  const setup = async (s: Server, id: string) => {
    const chat = await watch(s, id);
    await chat.until(idle);
    const before = texts(await chat.until(idle)).length;
    await s.post(`/sessions/${id}/prompt`, { text: "role" });
    // The chat of a loaded session has its earlier replies: the new one is the last.
    const reply = (await chat.until((v) => texts(v).length === before + 2 && idle(v))).items.at(-1)?.item;
    await chat.close();
    if (reply?.kind !== "message" || reply.content[0]?.type !== "text") throw new Error("no reply");
    return JSON.parse(reply.content[0].text).meta.claudeCode.options;
  };
  expect(await setup(server, session.id)).toMatchObject({ settings: { skillOverrides: { "hc-sessions": "off" } } });

  // A change reaches the session when it is loaded again (after a wake or a restart).
  overrides = { "hc-sessions": "on", meatspace: "off" };
  await server.agents.close();
  const restarted = makeServer(server.dirs, undefined, () => overrides);
  expect(await setup(restarted, session.id)).toMatchObject({
    settings: { skillOverrides: { "hc-sessions": "on", meatspace: "off" } },
  });

  // No overrides, no settings at all.
  overrides = {};
  const plain = await createSession(makeServer(server.dirs, undefined, () => overrides));
  expect(sessionMeta(undefined, {})._meta.claudeCode.options).toEqual({
    env: { MEATSPACE: "1", MEATSTICK: "1", CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: "400000", ...TOOL_TIMES },
  });
  expect(plain.id).toBeDefined();
});

test("idle compaction starts at 40% of the session's context window", () => {
  expect(idleCompactMinTokens(1_000_000)).toBe("400000");
  expect(idleCompactMinTokens(200_000)).toBe("80000"); // the adapter floors it at 100k
  expect(idleCompactMinTokens()).toBe("400000"); // size not known yet: assumes 1M
  const env = sessionMeta(undefined, {}, undefined, 500_000)._meta.claudeCode.options.env;
  expect(env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS).toBe("200000");
});

test("folders the session may read without asking go in as additional directories", () => {
  expect(sessionMeta(undefined, {}, undefined, undefined, ["/a"])._meta.claudeCode.options).toMatchObject({
    additionalDirectories: ["/a"],
  });
});

test("a session with tools gets turn hooks that call its pending_briefing and turn_stopped tools", () => {
  // They wait longer than a restart of the server takes.
  const hook = (tool: string, input = {}) => ({
    hooks: [{ type: "mcp_tool", server: "meatspace", tool, input, timeout: 86_400 }],
  });
  expect(sessionMeta(undefined, {}, true)._meta.claudeCode.options).toMatchObject({
    settings: {
      hooks: {
        UserPromptSubmit: [hook("pending_briefing", { prompt: "${prompt}" })],
        SessionStart: [{ matcher: "compact", ...hook("after_compaction") }],
        Stop: [hook("turn_stopped")],
        StopFailure: [hook("turn_stopped", { error: "${error}" })],
      },
    },
  });
});

test("a role's starting mode is the mode its agents start in, unless the start asks for another", async () => {
  const server = makeServer();
  server.roles.create({ id: "planner", name: "Planner", description: "", permissionMode: "plan", prompt: "" });
  const cwd = project(server);
  const started = async (body: object) => AgentSession.parse(await (await server.post("/sessions", body)).json());
  expect((await started({ cwd, role: "planner" })).modes?.currentModeId).toBe("plan");
  expect((await started({ cwd, role: "planner", mode: "default" })).modes?.currentModeId).toBe("default");
  expect((await started({ cwd })).modes?.currentModeId).toBe("auto");
});

test("starting from a missing, broken or unusable role fails", async () => {
  const server = makeServer();
  const cwd = project(server);
  expect((await server.post("/sessions", { cwd, role: "nobody" })).status).toBe(404);
  expect((await server.post("/sessions", { cwd, role: "Bad Id" })).status).toBe(400);
  mkdirSync(server.roles.dir, { recursive: true });
  writeFileSync(join(server.roles.dir, "broken.md"), "no frontmatter");
  expect((await server.post("/sessions", { cwd, role: "broken" })).status).toBe(400);
  server.roles.create({ id: "odd", name: "Odd", description: "", model: "gpt-9", prompt: "" });
  const odd = await server.post("/sessions", { cwd, role: "odd" });
  expect(odd.status).toBe(400);
  expect(await odd.json()).toEqual({ error: expect.stringContaining("can't use model gpt-9") });
  expect(await server.call("/sessions").then((r) => r.json())).toEqual([]);
});

const MINUTE = 60_000;
const asleep = (v: { session?: AgentSession }) => v.session?.state === "asleep";
const listed = async (server: Server) =>
  Object.fromEntries(
    (await server.call("/sessions").then((r) => r.json() as Promise<AgentSession[]>)).map((s) => [s.id, s.state]),
  );
const activityTypes = (server: Server, id: string) => server.activity.read(id, 0, 1000).events.map((e) => e.type);

test("the sleep check sleeps only sessions idle long enough, never running ones or ones waiting on an answer", async () => {
  let now = 0;
  const server = makeServer(undefined, () => now);
  const [quiet, busy, asking, recent] = await Promise.all([1, 2, 3, 4].map(() => createSession(server)));
  if (!quiet || !busy || !asking || !recent) throw new Error("no sessions");
  const chats = await Promise.all([quiet, busy, asking, recent].map((s) => watch(server, s.id)));
  await Promise.all(chats.map((c) => c.until(idle)));
  const [, busyChat, askingChat, recentChat] = chats;
  if (!busyChat || !askingChat || !recentChat) throw new Error("no chats");

  await server.post(`/sessions/${busy.id}/prompt`, { text: "wait" });
  await busyChat.until((v) => v.session?.state === "running");
  await server.post(`/sessions/${asking.id}/prompt`, { text: "tool" });
  const permission = (await askingChat.until((v) => v.items.some(({ item }) => item.kind === "permission"))).items
    .map(({ item }) => item)
    .find((i) => i.kind === "permission");
  if (permission?.kind !== "permission") throw new Error("no permission");
  now = 20 * MINUTE;
  await server.post(`/sessions/${recent.id}/prompt`, { text: "hello" });
  await recentChat.until((v) => texts(v).includes("agent: echo: hello") && idle(v));

  // Not yet idle long enough.
  now = 29 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([]);

  now = 31 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([quiet.id]);
  expect(await listed(server)).toEqual({
    [quiet.id]: "asleep",
    [busy.id]: "running",
    [asking.id]: "running",
    [recent.id]: "idle",
  });
  expect(activityTypes(server, quiet.id)).toContain("session_slept");
  expect(activityTypes(server, recent.id)).not.toContain("session_slept");
  // It's closed in the agent.
  await server.post(`/sessions/${recent.id}/prompt`, { text: "open" });
  const open = await recentChat.until((v) => texts(v).some((t) => t.startsWith("agent: [")) && idle(v));
  const openIds = JSON.parse(texts(open).at(-1)?.slice("agent: ".length) ?? "[]");
  expect(openIds).not.toContain(quiet.id);
  expect(openIds).toContain(busy.id);

  // Once their turns end, the others sleep too, after their own idle time.
  await server.post(`/sessions/${busy.id}/cancel`);
  await server.post(`/sessions/${asking.id}/permissions/${permission.requestId}`, { optionId: "allow" });
  await Promise.all([busyChat, askingChat].map((c) => c.until(idle)));
  now = 60 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([]);
  now = 62 * MINUTE;
  expect((await server.agents.sleepIdle(30 * MINUTE)).sort()).toEqual([busy.id, asking.id, recent.id].sort());
  for (const c of chats) await c.until(asleep);
  for (const c of chats) await c.close();
});

test("a session in a turn is at work, but not while the turn waits on the user's answer", async () => {
  const server = makeServer();
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  expect(server.agents.atWork()).toEqual([]);
  await server.post(`/sessions/${session.id}/prompt`, { text: "wait" });
  expect(server.agents.atWork()).toEqual([{ id: session.id, doing: "a turn" }]);
  // Seen running first: the stream still shows the idle from before the turn.
  await chat.until((v) => v.session?.state === "running");
  await server.post(`/sessions/${session.id}/cancel`);
  await chat.until(idle);
  expect((await server.post(`/sessions/${session.id}/prompt`, { text: "ask" })).status).toBe(202);
  await chat.until((v) => v.session?.waiting !== undefined);
  expect(server.agents.atWork()).toEqual([]);
  await chat.close();
});

test("a session with a Monitor running shows it and isn't put to sleep until it ends", async () => {
  let now = 0;
  const server = makeServer(undefined, () => now);
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await server.post(`/sessions/${session.id}/prompt`, { text: "monitor" });
  await chat.until((v) => texts(v).includes("agent: monitor") && idle(v) && v.session?.background === 1);
  expect(activityTypes(server, session.id)).toContain("background_task");

  now = 60 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([]);
  expect(server.agents.atWork()).toEqual([{ id: session.id, doing: "background work" }]);

  await server.post(`/sessions/${session.id}/prompt`, { text: "monitor ends" });
  await chat.until((v) => texts(v).includes("agent: monitor ends") && idle(v) && v.session?.background === undefined);
  now = 120 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([session.id]);
  await chat.close();
});

test("a session whose agent has itself woken isn't put to sleep until after that", async () => {
  let now = 0;
  const server = makeServer(undefined, () => now);
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await server.post(`/sessions/${session.id}/prompt`, { text: "wake me in 3600" });
  await chat.until((v) => texts(v).includes("agent: wake me in 3600") && idle(v));
  now = 60 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([]);
  now = 66 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([session.id]);
  await chat.close();
});

test("a session in a turn only its hook told of isn't put to sleep while it shows work, but is once it's silent", async () => {
  let now = 0;
  const server = makeServer(undefined, () => now);
  const { id } = await createSession(server);
  const chat = await watch(server, id);
  await server.post(`/sessions/${id}/prompt`, { text: "works later" });
  await chat.until((v) => v.session?.state === "running");
  await chat.until(idle);
  await server.agents.autonomousBriefing(id);
  now = 29 * MINUTE;
  writeFileSync(join(server.dirs.transcripts, "work"), "");
  await chat.until((v) => texts(v).includes("agent: still working"));
  now = 58 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([]);
  expect((await server.post(`/sessions/${id}/sleep`)).status).toBe(409);
  // Its idle time counts from its end.
  server.agents.autonomousTurnStopped(id);
  now = 87 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([]);

  // One that never ends counts from its last sign of work.
  await server.agents.autonomousBriefing(id);
  now = 118 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([id]);
  await chat.close();
});

test("a turn the server's stop kills is one a restart cut off, though it fails", async () => {
  const server = makeServer();
  const { id } = await createSession(server);
  await server.post(`/sessions/${id}/prompt`, { text: "wait" });
  await server.agents.close();
  await expect.poll(() => activityTypes(server, id)).toContain("turn_over");
  expect(turnCutOffByRestart(server.activity.events(id))).toBe(true);
});

test("a session with a background subagent running shows as waiting and isn't put to sleep until its report turn", async () => {
  let now = 0;
  const server = makeServer(undefined, () => now);
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await server.post(`/sessions/${session.id}/prompt`, { text: "subagent" });
  await chat.until((v) => texts(v).includes("agent: subagent") && idle(v) && v.session?.background === 1);
  now = 60 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([]);

  await server.post(`/sessions/${session.id}/prompt`, { text: "subagent ends" });
  await chat.until((v) => texts(v).includes("agent: subagent ends") && idle(v) && v.session?.background === undefined);
  now = 120 * MINUTE;
  expect(await server.agents.sleepIdle(30 * MINUTE)).toEqual([session.id]);
  await chat.close();
});

test("a subagent that Claude Code puts in the background by itself counts too", async () => {
  const server = makeServer();
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await server.post(`/sessions/${session.id}/prompt`, { text: "subagent unasked" });
  await chat.until((v) => texts(v).includes("agent: subagent unasked") && idle(v) && v.session?.background === 1);
  await server.post(`/sessions/${session.id}/prompt`, { text: "subagent ends" });
  await chat.until((v) => texts(v).includes("agent: subagent ends") && idle(v) && v.session?.background === undefined);
  await chat.close();
});

test("a subagent whose turn doesn't name it is ended at the turn's end by the notice in the transcript (task 386)", async () => {
  // A real case: the turn that took the report was described "Claude Code started a turn without a prompt.",
  // so no update named the subagent; its completed notice (tool-use-id = the launch call id) was in the transcript.
  const notice =
    "<task-notification>\n<task-id>a5d64f4444bfcc4aa</task-id>\n<tool-use-id>agent1</tool-use-id>\n<status>completed</status>\n" +
    '<summary>Agent "Review it" finished</summary>\n</task-notification>';
  let notices = async () => "";
  const server = makeServer(undefined, undefined, undefined, undefined, () => notices());
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await server.post(`/sessions/${session.id}/prompt`, { text: "subagent" });
  await chat.until((v) => texts(v).includes("agent: subagent") && idle(v) && v.session?.background === 1);
  // A transcript that can't be read doesn't keep the turn from ending.
  notices = async () => {
    throw new Error("too long");
  };
  await server.post(`/sessions/${session.id}/prompt`, { text: "hello" });
  await chat.until((v) => texts(v).includes("agent: echo: hello") && idle(v) && v.session?.background === 1);
  notices = async () => notice;
  await server.post(`/sessions/${session.id}/prompt`, { text: "subagent ends unnamed" });
  await chat.until(
    (v) => texts(v).includes("agent: subagent ends unnamed") && idle(v) && v.session?.background === undefined,
  );
  await chat.close();
});

test("stop clears a wait on background work and ends an autonomous turn that never ends", async () => {
  const server = makeServer();
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await server.post(`/sessions/${session.id}/prompt`, { text: "monitor" });
  await chat.until((v) => idle(v) && v.session?.background === 1);
  await server.post(`/sessions/${session.id}/cancel`);
  await chat.until((v) => idle(v) && v.session?.background === undefined);

  await server.post(`/sessions/${session.id}/prompt`, { text: "stuck turn" });
  await chat.until((v) => v.session?.state === "running" && texts(v).includes("agent: stuck turn"));
  await server.post(`/sessions/${session.id}/cancel`);
  await chat.until(idle);

  // Its Stop hook ends such a turn too, though no start hook marked it.
  await server.post(`/sessions/${session.id}/prompt`, { text: "stuck turn" });
  await chat.until((v) => v.session?.state === "running");
  server.agents.autonomousTurnStopped(session.id);
  await chat.until(idle);
  await server.post(`/sessions/${session.id}/sleep`);
  await chat.until(asleep);
  await chat.close();
});

test("stop cancels a turn only its hook told of, and ends it", async () => {
  const server = makeServer();
  const { id } = await createSession(server);
  const chat = await watch(server, id);
  await server.post(`/sessions/${id}/prompt`, { text: "woke" });
  await chat.until((v) => texts(v).some((t) => t.includes("still working")) && idle(v));
  await server.agents.autonomousBriefing(id);
  await chat.until((v) => !!v.session?.ownTurn);
  await server.post(`/sessions/${id}/cancel`);
  await chat.until((v) => !v.session?.ownTurn && texts(v).some((t) => t.endsWith("cancelled")));
  expect(activityTypes(server, id)).toContain("turn_over");
  await chat.close();
});

test("a turn Claude Code started that shows no work is a bare notice and ends by itself", async () => {
  const server = makeServer(undefined, undefined, undefined, 100);
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await server.post(`/sessions/${session.id}/prompt`, { text: "stuck turn" });
  await chat.until((v) => v.session?.state === "running");
  await chat.until(idle);
  await chat.close();
});

test("housekeeping updates after a bare notice's start don't count as work (restart recovery, task 382)", async () => {
  const server = makeServer(undefined, undefined, undefined, 100);
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await server.post(`/sessions/${session.id}/prompt`, { text: "stuck turn noisy" });
  await chat.until((v) => texts(v).includes("agent: stuck turn noisy") && idle(v));
  // The turn Claude Code starts after it is logged; then the noise (no work) must not keep it running.
  await expect.poll(() => activityTypes(server, session.id).includes("background_task")).toBe(true);
  await chat.until((v) => v.session?.state === "running");
  await chat.until(idle);
  expect(activityTypes(server, session.id).filter((t) => t === "background_task")).toHaveLength(2);
  await chat.close();
});

/** A session, with a check that its log alone gives the turn it's in and its background work (task 436). */
async function rebuildable() {
  const server = makeServer();
  const session = await createSession(server);
  const { id } = session;
  const chat = await watch(server, id);
  const prompt = (text: string) => server.post(`/sessions/${id}/prompt`, { text });
  /** What the log gives, once it's checked against what the session shows. */
  const fromLog = () => {
    const { turn, work } = rebuild(server.activity.events(id));
    const shown = server.agents.get(id);
    expect(work.shown).toEqual({ background: shown?.background, backgroundWork: shown?.backgroundWork });
    expect(turn.hooked).toBe(!!shown?.ownTurn);
    expect(turn.current !== undefined && turn.current.kind !== "hook").toBe(shown?.state === "running");
    return turn.current;
  };
  return { server, id, chat, prompt, fromLog };
}

test("the log alone gives the turn a session is in and its background work", async () => {
  const { server, id, chat, prompt, fromLog } = await rebuildable();

  await prompt("wait");
  await chat.until((v) => v.session?.state === "running");
  expect(fromLog()).toEqual({
    kind: "prompted",
    command: expect.any(String),
    text: "wait",
    fromUser: true,
    update: true,
    fast: false,
    stopped: false,
  });
  await server.post(`/sessions/${id}/cancel`);
  await chat.until(idle);
  expect(fromLog()).toBeUndefined();

  await prompt("limit");
  await chat.until((v) => v.items.some(({ item }) => item.kind === "error") && idle(v));
  expect(fromLog()).toBeUndefined();

  await prompt("monitor");
  await chat.until((v) => idle(v) && v.session?.background === 1);
  await prompt("subagent");
  await chat.until((v) => idle(v) && v.session?.background === 2);
  expect(fromLog()).toBeUndefined();

  // A turn only its hook tells of.
  await server.agents.autonomousBriefing(id);
  expect(fromLog()).toEqual({ kind: "hook" });
  server.agents.autonomousTurnStopped(id);
  expect(fromLog()).toBeUndefined();

  // One seen from its task, that its hook tells of too.
  await prompt("stuck turn");
  await chat.until((v) => texts(v).includes("agent: stuck turn") && v.session?.state === "running");
  await expect.poll(() => rebuild(server.activity.events(id)).turn.own?.taskId).toBe("turn9");
  await server.agents.autonomousBriefing(id);
  expect(fromLog()).toMatchObject({ kind: "own", taskId: "turn9", hooked: true });
  server.agents.autonomousTurnStopped(id);
  expect(fromLog()).toBeUndefined();

  // Stop ends the background work.
  await server.post(`/sessions/${id}/cancel`);
  await chat.until((v) => idle(v) && v.session?.background === undefined);
  expect(fromLog()).toBeUndefined();

  // Asleep, nothing of it is left.
  await server.post(`/sessions/${id}/sleep`);
  await chat.until(asleep);
  expect(fromLog()).toBeUndefined();
  await chat.close();
});

test("the log alone gives the turn run again after a login, and what a crash left", async () => {
  const { server, id, chat, prompt, fromLog } = await rebuildable();
  // A turn that failed for the login is over; the session sleeps, and a login wakes it to run the turn again.
  const loggedOut = join(server.dirs.transcripts, "logged-out");
  writeFileSync(loggedOut, "");
  await prompt("wait");
  await expect.poll(() => server.agents.hostsWaitingForLogin().size).toBe(1);
  expect(server.agents.turnsWaitingForLogin()).toEqual([id]);
  expect(fromLog()).toBeUndefined();
  await server.post(`/sessions/${id}/sleep`);
  await chat.until(asleep);
  rmSync(loggedOut);
  server.agents.loginRestored("local");
  await chat.until((v) => v.session?.state === "running");
  expect(fromLog()).toMatchObject({ kind: "prompted", fromUser: true, update: true });
  await server.post(`/sessions/${id}/cancel`);
  await chat.until(idle);

  await prompt("crash");
  await chat.until((v) => v.session?.state === "dead");
  expect(fromLog()).toBeUndefined();
  await chat.close();
  await server.agents.open(id);
  await prompt("wait");
  expect(fromLog()).toMatchObject({ kind: "prompted" });
});

test("a sleeping session is shown without waking it, wakes by command or on a prompt, and keeps its history", async () => {
  let now = 0;
  const server = makeServer(undefined, () => now);
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await server.post(`/sessions/${session.id}/prompt`, { text: "hello" });
  await chat.until((v) => texts(v).includes("agent: echo: hello") && idle(v));

  now = 31 * MINUTE;
  await server.agents.sleepIdle(30 * MINUTE);
  await chat.until(asleep);
  // Its modes and model stay shown, and one picked now is kept for its next wake.
  expect(chat.view.session?.modes?.currentModeId).toBe("auto");
  const put = (modeId: string) =>
    server.call(`/sessions/${session.id}/mode`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ modeId }),
    });
  expect((await put("nope")).status).toBe(400);
  expect((await put("plan")).status).toBe(204);
  await chat.until((v) => v.session?.modes?.currentModeId === "plan");
  // Asleep, anything else needing the agent is refused.
  expect((await server.call(`/sessions/${session.id}/mode`)).status).toBe(409);

  // Another browser sees the chat as it was, and doesn't wake it.
  const other = await watch(server, session.id);
  await other.until((v) => asleep(v) && texts(v).includes("agent: echo: hello"));
  await other.close();
  expect((await listed(server))[session.id]).toBe("asleep");

  // Wake: the watcher stays on, gets a new epoch with the replayed history, in the mode picked while asleep.
  const woke = await server.post(`/sessions/${session.id}/wake`);
  expect(woke.status).toBe(200);
  expect(AgentSession.parse(await woke.json()).state).toBe("idle");
  await chat.until((v) => idle(v) && v.session?.modes?.currentModeId === "plan");
  expect(texts(chat.view)).toEqual(["user: hello", "agent: echo: hello"]);
  expect(chat.view.items.every((i) => i.history)).toBe(true);
  expect(chat.events.filter((e) => e.event.type === "reset")).toHaveLength(2);

  // Sending to a sleeping session wakes it first.
  now = 62 * MINUTE;
  await server.agents.sleepIdle(30 * MINUTE);
  await chat.until(asleep);
  expect((await server.post(`/sessions/${session.id}/prompt`, { text: "again" })).status).toBe(202);
  await chat.until((v) => texts(v).includes("agent: echo: again") && idle(v));
  expect(texts(chat.view)).toEqual(["user: hello", "agent: echo: hello", "user: again", "agent: echo: again"]);
  await chat.close();

  const types = activityTypes(server, session.id).filter((t) => t.startsWith("session_") || t === "prompt");
  expect(types).toEqual([
    "session_created",
    "prompt",
    "session_slept",
    "session_woken",
    "session_slept",
    "session_woken",
    "prompt",
  ]);
});

test("sleep puts a session to sleep now, but not while a turn runs; one already asleep stays so", async () => {
  const server = makeServer();
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await chat.until(idle);

  await server.post(`/sessions/${session.id}/prompt`, { text: "wait" });
  await chat.until((v) => v.session?.state === "running");
  expect((await server.post(`/sessions/${session.id}/sleep`)).status).toBe(409);
  await server.post(`/sessions/${session.id}/cancel`);
  await chat.until(idle);

  const slept = await server.post(`/sessions/${session.id}/sleep`);
  expect(slept.status).toBe(200);
  expect(AgentSession.parse(await slept.json()).state).toBe("asleep");
  await chat.until(asleep);
  expect(activityTypes(server, session.id)).toContain("session_slept");
  const again = await server.post(`/sessions/${session.id}/sleep`);
  expect(AgentSession.parse(await again.json()).state).toBe("asleep");
  expect((await server.post("/sessions/nope/sleep")).status).toBe(404);
  await chat.close();
});

test("a session stays asleep across a restart until it's woken", async () => {
  let now = 0;
  const first = makeServer(undefined, () => now);
  const session = await createSession(first);
  const chat = await watch(first, session.id);
  await first.post(`/sessions/${session.id}/prompt`, { text: "hello" });
  await chat.until((v) => texts(v).includes("agent: echo: hello") && idle(v));
  await chat.close();
  now = 31 * MINUTE;
  await first.agents.sleepIdle(30 * MINUTE);
  await first.agents.close();

  const second = makeServer(first.dirs);
  expect((await listed(second))[session.id]).toBe("asleep");
  // Shown asleep with its chat from the activity log, without starting the agent.
  const shown = await watch(second, session.id);
  await shown.until((v) => asleep(v) && texts(v).length === 2);
  expect(texts(shown.view)).toEqual(["user: hello", "agent: echo: hello"]);
  expect(shown.view.items.every((i) => i.history)).toBe(true);
  expect(activityTypes(second, session.id)).not.toContain("session_woken");
  // A wake replays the transcript in a new epoch: the same chat, nothing doubled.
  expect((await second.post(`/sessions/${session.id}/wake`)).status).toBe(200);
  await shown.until(idle);
  expect(texts(shown.view)).toEqual(["user: hello", "agent: echo: hello"]);
  await shown.close();
  expect((await listed(second))[session.id]).toBe("idle");
  expect(activityTypes(second, session.id)).toContain("session_woken");
});

test("a prompt sent while a session is being closed waits for the close, then wakes it", async () => {
  let now = 0;
  const server = makeServer(undefined, () => now);
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await chat.until(idle);
  now = 31 * MINUTE;
  const slept = server.agents.sleepIdle(30 * MINUTE);
  expect((await server.post(`/sessions/${session.id}/prompt`, { text: "hi" })).status).toBe(202);
  expect(await slept).toEqual([session.id]);
  await chat.until((v) => texts(v).includes("agent: echo: hi") && idle(v));
  await chat.close();
});

test("a wake that fails leaves the session asleep, with the error and its chat from the log", async () => {
  let now = 0;
  const server = makeServer(undefined, () => now);
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await server.post(`/sessions/${session.id}/prompt`, { text: "hello" });
  await chat.until((v) => texts(v).includes("agent: echo: hello") && idle(v));
  now = 31 * MINUTE;
  await server.agents.sleepIdle(30 * MINUTE);
  // The transcript is gone, so the agent can't load it.
  rmSync(join(server.dirs.transcripts, `${session.id}.json`));
  expect((await server.post(`/sessions/${session.id}/wake`)).status).toBe(500);
  await chat.until((v) => asleep(v) && !!v.session?.error);
  expect(texts(chat.view)).toEqual(["user: hello", "agent: echo: hello"]);
  expect((await listed(server))[session.id]).toBe("asleep");
  await chat.close();
});

test("a session whose transcript was never written (a restart came first) shows as crashed, not idle", async () => {
  const first = makeServer();
  const session = await createSession(first);
  await first.agents.close();
  // The agent never wrote anything for it: nothing to load.
  rmSync(join(first.dirs.transcripts, `${session.id}.json`));

  const second = makeServer(first.dirs);
  expect((await second.post(`/sessions/${session.id}/prompt`, { text: "hello" })).status).toBe(500);
  expect((await listed(second))[session.id]).toBe("dead");
  expect(second.activity.events(session.id).map((e) => e.type)).toContain("session_crashed");
});

test("after a restart, viewing an agent shows its chat from the log without loading it; a prompt loads it", async () => {
  const first = makeServer();
  const session = await createSession(first);
  const chat = await watch(first, session.id);
  await first.post(`/sessions/${session.id}/prompt`, { text: "hello" });
  await chat.until((v) => texts(v).includes("agent: echo: hello") && idle(v));
  await chat.close();
  await first.agents.close();

  const second = makeServer(first.dirs);
  const view = await watch(second, session.id);
  const resets = () => view.events.filter((e) => e.event.type === "reset").length;
  // The chat comes from the log, with the commands it last had, and stays there: nothing loads it.
  await view.until((v) => v.items.length === 2 && v.commands.length > 0);
  const late = await watch(second, session.id);
  await late.until((v) => !!v.session);
  expect(texts(late.view)).toEqual(["user: hello", "agent: echo: hello"]);
  await late.close();
  await new Promise((r) => setTimeout(r, 300));
  expect(second.activity.events(session.id).map((e) => e.type)).not.toContain("session_loaded");
  expect(resets()).toBe(1);
  // A prompt loads it; the load takes the view over: a reset, then the replay, with nothing doubled.
  await second.post(`/sessions/${session.id}/prompt`, { text: "again" });
  await view.until((v) => texts(v).includes("agent: echo: again") && idle(v));
  expect(resets()).toBe(2);
  expect(texts(view.view)).toHaveLength(4);
  await view.close();
});

test("ending an agent stops it and forgets it", async () => {
  const server = makeServer();
  const session = await createSession(server);
  const chat = await watch(server, session.id);
  await server.post(`/sessions/${session.id}/prompt`, { text: "hello" });
  await chat.until((v) => idle(v) && texts(v).length === 2);
  const ended = await server.call(`/sessions/${session.id}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
  });
  expect(ended.status).toBe(204);
  await chat.until((v) => v.session?.state === "dead");
  expect(await server.call("/sessions").then((r) => r.json())).toEqual([]);
  expect(server.activity.events(session.id).at(-1)?.type).toBe("session_ended");
  expect(
    (
      await server.call(`/sessions/${session.id}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
      })
    ).status,
  ).toBe(404);
  await chat.close();

  // After a restart it's still gone.
  await server.agents.close();
  const again = makeServer(server.dirs);
  expect(await again.call("/sessions").then((r) => r.json())).toEqual([]);
});

test("a fast message's turn runs at low effort, and the session's own is put back and never recorded (task 428)", async () => {
  const dirs = { config: tmp(), transcripts: tmp(), projects: tmp() };
  writeFileSync(join(dirs.transcripts, "effort"), "");
  const server = makeServer(dirs);
  const { id } = await createSession(server);
  const { view, until } = await watch(server, id);
  const said = () => view.items.flatMap(({ item }) => (item.kind === "message" ? [JSON.stringify(item.content)] : []));
  const ask = async (fast: boolean, replies: number) => {
    await server.agents.prompt(id, "effort", { fromUser: true, fast });
    await until((v) => v.session?.state === "idle" && said().filter((t) => t.includes("effort ")).length === replies);
    return said().at(-1);
  };
  expect(await ask(true, 1)).toContain("effort low");
  expect(server.agents.get(id)?.effort?.current).toBe("high");
  expect(await ask(false, 2)).toContain("effort high");
});

test("a model switch during a fast turn doesn't leave the session on low effort (task 428)", async () => {
  const dirs = { config: tmp(), transcripts: tmp(), projects: tmp() };
  writeFileSync(join(dirs.transcripts, "effort"), "");
  const server = makeServer(dirs);
  const { id } = await createSession(server);
  const { view, until } = await watch(server, id);
  await server.agents.prompt(id, "wait", { fromUser: true, fast: true });
  await server.agents.setModel(id, "opus");
  expect(server.agents.get(id)?.effort?.current).toBe("high");
  await server.agents.cancel(id);
  await vi.waitFor(() => expect(server.agents.get(id)?.state).toBe("idle"));
  await server.agents.prompt(id, "effort", { fromUser: true });
  await until((v) => v.items.some(({ item }) => JSON.stringify(item).includes("effort high")));
  expect(view.session?.effort?.current).toBe("high");
});
