import { afterEach, expect, test, vi } from "vitest";
import type { AgentManager } from "../manager";
import { makeTestAgents } from "../testing/fake";
import { EventStore } from "./event-store";

// What the agents say, from the holder through the manager into the log.

const running: AgentManager[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const agents of running.splice(0)) await agents.close();
});

async function start() {
  const added = vi.spyOn(EventStore.prototype, "add");
  const { agents, activity, dir } = makeTestAgents();
  running.push(agents);
  const { id } = await agents.create(dir);
  const held = () => (added.mock.contexts[0] as EventStore).size().events;
  const turn = async (text: string) => {
    await agents.prompt(id, text);
    await vi.waitFor(() => expect(agents.get(id)?.state).toBe("idle"), { timeout: 5000 });
  };
  const log = () => activity.events(id);
  const waiting = () =>
    vi.waitFor(() => expect(log().some((e) => e.type === "permission_request")).toBe(true), { timeout: 5000 });
  return { agents, activity, id, held, turn, log, waiting };
}

test("what the agent said is logged with its event, what the server did without; nothing is held after the turn", async () => {
  const { turn, log, held } = await start();
  await turn("hello");
  const events = log();
  const prompt = events.find((e) => e.type === "prompt");
  expect(prompt).toBeDefined();
  expect(prompt?.event).toBeUndefined();
  const [reply, end] = ["message", "turn_end"].map((type) => events.find((e) => e.type === type)?.event);
  expect(reply?.holder).toBe(end?.holder);
  expect(reply?.n).toBeLessThan(end?.n ?? 0);
  await vi.waitFor(() => expect(held()).toBe(0));
});

test("a running turn's events are held until it ends", async () => {
  const { agents, id, held, waiting } = await start();
  await agents.prompt(id, "tool");
  await waiting();
  expect(held()).toBeGreaterThan(0);
  await agents.cancel(id);
  await vi.waitFor(() => expect(agents.get(id)?.state).toBe("idle"), { timeout: 5000 });
  await vi.waitFor(() => expect(held()).toBe(0));
});

test("a turn the agent started that's ended without an event of its own leaves nothing held either", async () => {
  const { agents, id, held } = await start();
  await agents.prompt(id, "stuck turn");
  await vi.waitFor(() => expect(agents.lastMessage(id)).toBe("stuck turn"), { timeout: 5000 });
  await vi.waitFor(() => expect(held()).toBeGreaterThan(0));
  agents.autonomousTurnStopped(id);
  expect(agents.get(id)?.state).toBe("idle");
  expect(held()).toBe(0);
});

test("whoever hears of a turn's end finds it in the log", async () => {
  const { agents, turn, log } = await start();
  const seen: boolean[] = [];
  agents.on((e) => {
    if (e.type === "turn_end") seen.push(log().some((l) => l.type === "turn_end"));
  });
  await turn("hello");
  expect(seen).toEqual([true]);
});

test("a server's stop isn't an answer to what the agent asks", async () => {
  const { agents, id, log, waiting } = await start();
  await agents.prompt(id, "tool");
  await waiting();
  await agents.close();
  await vi.waitFor(() => expect(log().some((e) => e.type === "turn_over")).toBe(true));
  const after = log().slice(log().findIndex((e) => e.type === "server_stopping"));
  expect(after.map((e) => e.type)).not.toContain("permission_answer");
});

test("an agent process that dies takes its events along: the crash has its own", async () => {
  const { agents, id, log, held } = await start();
  await agents.prompt(id, "crash");
  await vi.waitFor(() => expect(agents.get(id)?.state).toBe("dead"), { timeout: 5000 });
  expect(log().find((e) => e.type === "session_crashed")?.event).toBeDefined();
  expect(held()).toBe(0);
});
