import { type Space, Task, WhatsNewList } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "../chain/testing/server";

// QA flows for new updates and What's new (task 077), through the HTTP API with the fake ACP agent.

afterEach(stopServers);

type Server = ReturnType<typeof makeServer>;
const whatsNew = async (s: Server) =>
  WhatsNewList.parse(await (await s.call("/spaces/whats-new")).json()).map(({ name, reason, path }) => ({
    name,
    reason,
    path,
  }));
const newUpdates = async (s: Server, space: Space) =>
  ((await (await s.call(`/spaces/${space.id}`)).json()) as { newUpdates: boolean }).newUpdates;
const seen = async (s: Server, space: Space) =>
  expect((await s.call(`/spaces/${space.id}/seen`, { method: "POST" })).status).toBe(204);

test("agents' turns (a brief, a message) give new updates; a briefing alone, a note of a finished child and a task with it off don't", async () => {
  const s = makeServer();
  const lead = await s.createSpace("Lead");
  const leadAgent = await s.startSpace(lead);
  const started = await s.result(leadAgent, "start_worker", {
    name: "Worker",
    brief: "do it",
    folder: { kind: "auto" },
  });
  await seen(s, lead);
  const worker = s.spaces.get(started.spaceId);
  await until(async () => (await s.inboxOf(started.sessionId)).find((e) => e.kind === "brief")?.deliveredAt, "brief");
  await s.idle(started.sessionId);
  // The brief's turn gave the worker new updates.
  expect(await newUpdates(s, worker)).toBe(true);
  await seen(s, worker);
  // A message from the worker to its lead, in a turn of the worker's.
  const toLead = `mcp message_agent ${JSON.stringify({ spaceId: lead.id, text: "hi lead" })}`;
  s.chain.send({ to: started.sessionId, from: leadAgent, kind: "message", text: toLead });
  await until(async () => (await s.inboxOf(leadAgent)).find((e) => e.text === "hi lead")?.deliveredAt, "to the lead");
  await s.idle(leadAgent);
  await s.idle(started.sessionId);
  expect(await newUpdates(s, lead)).toBe(true);
  await seen(s, lead);
  await seen(s, worker);
  // A briefing alone isn't news, and neither is Meatspace's note that a child finished.
  s.chain.send({ to: leadAgent, from: null, kind: "briefing", text: "something changed" });
  await s.idle(leadAgent);
  s.chain.send({ to: leadAgent, from: null, kind: "auto_report", about: started.sessionId, text: "Worker finished" });
  await until(async () => (await s.inboxOf(leadAgent)).find((e) => e.text === "Worker finished")?.deliveredAt, "note");
  await s.idle(leadAgent);
  expect(await newUpdates(s, lead)).toBe(false);
});

test("a prompt through the sessions API, a slash command and a queued message of yours each give new updates", async () => {
  const s = makeServer();
  const space = await s.createSpace("Mine");
  const agent = await s.startSpace(space);
  await seen(s, space);
  expect(await s.ask(agent, "through sessions")).toContain("through sessions");
  expect(await newUpdates(s, space)).toBe(true);
  await seen(s, space);

  const run = await s.call(`/agents/sessions/${agent}/commands/review`, { method: "POST", body: { args: "x" } });
  expect(run.status).toBe(202);
  await until(() => s.agents.lastMessage(agent)?.includes("/review x"), "the command's turn");
  await s.idle(agent);
  expect(await newUpdates(s, space)).toBe(true);
  await seen(s, space);

  // "wait" runs until cancelled; "tool" is queued behind it and blocks on a permission.
  await s.call(`/spaces/${space.id}/agent/prompt`, { method: "POST", body: { text: "wait" } });
  await until(() => s.agents.get(agent)?.state === "running", "the wait turn");
  const queued = await s.call(`/spaces/${space.id}/agent/prompt`, { method: "POST", body: { text: "tool" } });
  expect(await queued.json()).toMatchObject({ kind: "user", text: "tool" });
  await s.call(`/spaces/${space.id}/agent/cancel`, { method: "POST" });
  const waiting = await until(() => s.agents.get(agent)?.waiting, "the queued turn's permission");
  // Seen while blocked: still listed, as blocked.
  await seen(s, space);
  expect(await whatsNew(s)).toEqual([{ name: "Mine", reason: "blocked", path: ["Mine"] }]);
  const requestId = (waiting as { request: { requestId: string } }).request.requestId;
  const answer = await s.call(`/spaces/${space.id}/agent/permissions/${requestId}`, {
    method: "POST",
    body: { optionId: "allow" },
  });
  expect(answer.status).toBe(204);
  await until(() => s.agents.get(agent)?.state === "idle", "the queued turn's end");
  expect(await whatsNew(s)).toEqual([{ name: "Mine", reason: "new_updates", path: ["Mine"] }]);
});

test("a task on a schedule gives its space new updates with “show in What's new” on, and not with it off", async () => {
  const s = makeServer();
  const on = await s.createSpace("On");
  const off = await s.createSpace("Off");
  const tasks: Task[] = [];
  for (const [space, showInWhatsNew] of [
    [on, true],
    [off, false],
  ] as const) {
    await s.startSpace(space);
    await seen(s, space);
    const body = {
      name: "tick",
      spaceId: space.id,
      schedule: "* * * * *",
      action: { kind: "prompt", text: "tick" },
      showInWhatsNew,
    };
    tasks.push(Task.parse(await (await s.call("/tasks", { method: "POST", body })).json()));
  }
  for (const task of tasks)
    await until(async () => {
      const agent = s.spaceAgents.of(task.spaceId)?.id as string;
      return (await s.inboxOf(agent)).some((e) => e.task === task.id && e.deliveredAt) && s.state(agent) === "idle";
    }, "a scheduled run");
  for (const task of tasks) await s.call(`/tasks/${task.id}`, { method: "DELETE" });
  expect(await whatsNew(s)).toEqual([{ name: "On", reason: "new_updates", path: ["On"] }]);
});

test("What's new paths follow a move; seen refuses a bad id, and a space deleted with updates drops out", async () => {
  const s = makeServer();
  const a = await s.createSpace("A");
  const b = await s.createSpace("B");
  const child = await s.createSpace("Child", a.id);
  await s.startSpace(child);
  expect(await whatsNew(s)).toEqual([{ name: "Child", reason: "new_updates", path: ["A", "Child"] }]);
  const move = await s.call(`/spaces/${child.id}/move`, { method: "POST", body: { parentId: b.id } });
  expect(move.status).toBe(200);
  expect(await whatsNew(s)).toEqual([{ name: "Child", reason: "new_updates", path: ["B", "Child"] }]);
  expect((await s.call("/spaces/BAD%20ID!/seen", { method: "POST" })).status).toBe(400);
  expect((await s.call(`/spaces/${b.id}`, { method: "DELETE" })).status).toBe(204);
  expect(await whatsNew(s)).toEqual([]);
  expect((await s.call(`/spaces/${child.id}/seen`, { method: "POST" })).status).toBe(404);
});

test("a blocked space carries the request it waits on, so it can be answered from What's new", async () => {
  const s = makeServer();
  const space = await s.createSpace("Asks");
  const agent = await s.startSpace(space);
  const stateOf = async () =>
    (await (await s.call(`/spaces/${space.id}`)).json()) as { state: string; waiting?: { requestId: string } };
  await s.call(`/spaces/${space.id}/agent/prompt`, { method: "POST", body: { text: "tool" } });
  const blocked = await until(async () => ((await stateOf()).state === "blocked" ? stateOf() : undefined), "blocked");
  expect(blocked.waiting).toMatchObject({ kind: "permission", toolCall: expect.anything() });
  const listed = WhatsNewList.parse(await (await s.call("/spaces/whats-new")).json());
  expect(listed[0]?.waiting?.requestId).toBe(blocked.waiting?.requestId);

  const answer = await s.call(`/spaces/${space.id}/agent/permissions/${blocked.waiting?.requestId}`, {
    method: "POST",
    body: { optionId: "allow" },
  });
  expect(answer.status).toBe(204);
  await s.idle(agent);
  expect((await stateOf()).waiting).toBeUndefined();
  expect((await whatsNew(s)).map((e) => e.reason)).toEqual(["new_updates"]);
});

test("a briefing never starts a turn; it goes on top of the next turn, an agent's message included", async () => {
  const s = makeServer();
  const agent = await s.startSpace(await s.createSpace("Lead"));
  await s.idle(agent);
  const turns: string[] = [];
  s.agents.on((e) => e.type === "turn_start" && turns.push(e.id));
  const entry = s.chain.send({
    to: agent,
    from: null,
    kind: "briefing",
    text: "[Meatspace briefing]\nsomething changed",
  });
  await new Promise((r) => setTimeout(r, 300));
  expect(turns).toEqual([]);
  expect((await s.inboxOf(agent)).find((e) => e.id === entry.id)?.deliveredAt).toBeUndefined();

  // An agent's message starts a turn, which carries it.
  s.chain.send({ to: agent, from: null, kind: "message", text: "hello" });
  await until(() => turns.length === 1, "the message's turn");
  await s.idle(agent);
  const prompt = (await s.activityOf(agent)).findLast((e) => e.type === "prompt") as { text: string };
  expect(prompt.text).toContain("something changed");
  expect(prompt.text).toContain("hello");
  expect((await s.inboxOf(agent)).find((e) => e.id === entry.id)?.deliveredAt).toBeTruthy();
});

test("a briefing held for the next prompt isn't in the Queued row: under an idle chat it looks like a stuck message", async () => {
  const s = makeServer();
  const space = await s.createSpace("Lead");
  const agent = await s.startSpace(space);
  await s.idle(agent);
  const queue = () => s.spaceAgents.queueOf(space.id);
  s.chain.send({ to: agent, from: null, kind: "briefing", text: "[Meatspace briefing]\nsomething changed" });
  expect(s.chain.heldBriefings(agent)).toHaveLength(1);
  expect(queue()).toEqual([]);
});
