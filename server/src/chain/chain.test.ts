import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { HOME_SPACE_ID, REPLACES_EARLIER } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "./testing/server";

const settle = () => new Promise((r) => setTimeout(r, 300));

// The chain of command end to end: the HTTP API, and the meatspace tools called by the fake ACP
// agent over MCP-over-ACP (`mcp <tool> <json>` prompts).

afterEach(stopServers);

/** A full garbage collection, without starting Node with --expose-gc. */
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

test("each session's tools act as that session, and nothing else reaches them", async () => {
  const s = makeServer();
  const { top, task, lead: manager, worker } = await s.spaceTeam();

  const me = await s.result(worker, "whoami");
  expect(me.session.sessionId).toBe(worker);
  expect(me.space).toEqual({ id: task.id, name: "Task" });
  expect(me.manager.sessionId).toBe(manager);
  const boss = await s.result(manager, "whoami");
  expect(boss.session.sessionId).toBe(manager);
  expect(boss.space).toEqual({ id: top.id, name: "Team" });
  // Team is under Home, which has no agent.
  expect(boss.manager).toBeNull();

  // No argument names the caller: a report claiming to be from the manager is still the worker's.
  await s.result(worker, "report", { text: "done", from: manager });
  const [entry] = await until(async () => {
    const entries = await s.inboxOf(manager);
    return entries.length ? entries : undefined;
  }, "the report");
  expect(entry?.from).toBe(worker);

  // A server id that wasn't registered, and one whose session has since slept, don't answer.
  expect(JSON.parse(await s.ask(worker, "mcp-on made-up whoami {}")).failed).toBeTruthy();
  const servers = JSON.parse(await s.ask(worker, "servers")) as { type: string; serverId: string }[];
  const old = servers.find((x) => x.type === "acp")?.serverId;
  expect(old).toBeTruthy();
  // After a collection, the MCP SDK's listen request no longer sees its cancel, so only closing
  // the tools ends it.
  gc();
  await s.agents.sleepIdle(0);
  await until(() => s.state(worker) === "asleep");
  const again = JSON.parse(await s.ask(worker, `mcp-on ${old} whoami {}`));
  expect(again.failed).toBeTruthy();
  // The woken session got a new registration, which works.
  expect((await s.result(worker, "whoami")).session.sessionId).toBe(worker);
  // Sleeping ended the sessions' tool subscriptions (Claude doesn't), leaving only the woken one's.
  expect(await s.ask(worker, "listens")).toBe("1");
}, 30_000);

test("a report lands in the manager's inbox and is delivered as a prompt, and logged", async () => {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();

  const { entryId } = await s.result(worker, "report", { text: "finished the task" });
  const delivered = await until(async () => (await s.inboxOf(manager)).find((e) => e.deliveredAt), "delivery");
  expect(delivered).toMatchObject({ id: entryId, to: manager, from: worker, kind: "report" });
  await s.idle(manager);
  const reply = s.agents.lastMessage(manager) ?? "";
  expect(reply).toContain(`[Meatspace inbox, entry ${entryId}] A report from`);
  expect(reply).toContain("finished the task");
  expect((await s.activityOf(manager)).some((e) => e.type === "inbox_delivered" && e.entryId === entryId)).toBe(true);
}, 30_000);

test("from the second message the user hasn't answered, the agent is told its reply replaces the last", async () => {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();
  const told = async (text: string) => {
    await s.result(worker, "report", { text });
    const prompt = () => s.agents.lastMessage(manager) ?? "";
    await until(() => prompt().includes(text), "delivery");
    await s.idle(manager);
    return prompt().includes(REPLACES_EARLIER);
  };

  expect(await told("one")).toBe(false);
  expect(await told("two")).toBe(true);
  // The reply that's there can stay: not every report is worth writing again for.
  expect(s.agents.lastMessage(manager)).toContain("and your end marker, and the reply they have stays");
  expect(await told("three")).toBe(true);
  await s.agents.prompt(manager, "thanks", { fromUser: true });
  await s.idle(manager);
  expect(await told("four")).toBe(false);
  expect(await told("five")).toBe(true);
}, 30_000);

test("a message wakes a sleeping agent", async () => {
  let now = 0;
  const s = makeServer(undefined, () => now);
  const { top, lead: manager, worker } = await s.spaceTeam();
  now = 60 * 60_000;
  expect(await s.agents.sleepIdle(30 * 60_000)).toContain(manager);
  await until(() => s.state(manager) === "asleep");

  await s.result(worker, "message_agent", { spaceId: top.id, text: "wake up" });
  await until(async () => (await s.inboxOf(manager)).find((e) => e.deliveredAt), "delivery");
  await s.idle(manager);
  expect(s.agents.lastMessage(manager)).toContain("wake up");
  expect((await s.activityOf(manager)).some((e) => e.type === "session_woken")).toBe(true);
}, 30_000);

test("delivery waits for a running turn to end, one entry per turn", async () => {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();
  expect((await s.prompt(manager, "wait")).status).toBe(202);
  await until(() => s.state(manager) === "running");

  await s.result(worker, "report", { text: "first" });
  await s.result(worker, "report", { text: "second" });
  const waiting = await s.inboxOf(manager);
  expect(waiting.map((e) => [e.text, e.deliveredAt])).toEqual([
    ["first", undefined],
    ["second", undefined],
  ]);

  await s.call(`/agents/sessions/${manager}/cancel`, { method: "POST" });
  // Each delivery is its own turn: both arrive, in order.
  await until(async () => (await s.inboxOf(manager)).every((e) => e.deliveredAt), "both deliveries");
  const [first, second] = await s.inboxOf(manager);
  expect(first?.deliveredAt && second?.deliveredAt && first.deliveredAt <= second.deliveredAt).toBe(true);
}, 30_000);

test("the inbox survives a restart and is delivered after it", async () => {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();
  expect((await s.prompt(manager, "wait")).status).toBe(202);
  await until(() => s.state(manager) === "running");
  await s.result(worker, "report", { text: "before the restart" });
  await stopServers();

  const after = makeServer(s.dirs);
  const delivered = await until(async () => (await after.inboxOf(manager)).find((e) => e.deliveredAt), "delivery");
  expect(delivered.text).toBe("before the restart");
  await after.idle(manager);
  expect(after.agents.lastMessage(manager)).toContain("before the restart");
}, 30_000);

test("an owed turn lost to a restart is settled, without a notice to the manager", async () => {
  const s = makeServer();
  const { task, lead: manager, worker } = await s.spaceTeam();
  // The manager briefs the worker (as a message) to wait, which runs until the restart.
  await s.result(manager, "message_agent", { spaceId: task.id, text: "wait" });
  await until(() => s.state(worker) === "running", "the worker's owed turn");
  expect((await s.inboxOf(worker))[0]?.owed).toBe(true);
  await stopServers();

  const after = makeServer(s.dirs);
  await until(async () => !(await after.inboxOf(worker))[0]?.owed, "the owed turn settled");
  // The manager gets no notice of its own: it hears in a briefing.
  expect((await after.inboxOf(manager)).filter((e) => e.kind === "auto_report")).toEqual([]);
  expect((await after.inboxOf(worker))[0]?.owed).toBeUndefined();
}, 30_000);

test("a worker waiting on background work still owes its report, until a turn ends with none left", async () => {
  const s = makeServer();
  const { task, lead: manager, worker } = await s.spaceTeam();
  await s.result(manager, "message_agent", { spaceId: task.id, text: "monitor" });
  await until(async () => (await s.inboxOf(worker))[0]?.deliveredAt, "the brief");
  await s.idle(worker);
  await settle();
  expect((await s.inboxOf(worker))[0]?.owed).toBe(true);

  await s.result(manager, "message_agent", { spaceId: task.id, text: "monitor ends" });
  await until(async () => !(await s.inboxOf(worker)).some((e) => e.text === "monitor" && e.owed), "settled");
}, 30_000);

test("an idle worker's debt is settled when a crash takes its background work", async () => {
  const s = makeServer();
  const { task, lead: manager, worker } = await s.spaceTeam();
  await s.result(manager, "message_agent", { spaceId: task.id, text: "monitor" });
  await until(async () => (await s.inboxOf(worker))[0]?.deliveredAt, "the brief");
  await s.idle(worker);

  // The manager's prompt takes down the agent process they share.
  void s.ask(manager, "crash");
  await until(async () => !(await s.inboxOf(worker))[0]?.owed, "settled");
}, 30_000);

test("a message to your manager counts as reporting", async () => {
  const s = makeServer();
  const { top, task, lead: manager, worker } = await s.spaceTeam();
  await s.result(manager, "message_agent", {
    spaceId: task.id,
    text: `mcp message_agent ${JSON.stringify({ spaceId: top.id, text: "on it" })}`,
  });
  await until(async () => (await s.inboxOf(manager)).find((e) => e.text === "on it"), "the message");
  await s.idle(worker);
  await s.idle(manager);
  expect((await s.inboxOf(manager)).filter((e) => e.kind === "auto_report")).toEqual([]);
}, 30_000);

/** start_worker's arguments for a worker in an Auto folder. */
const worker = (name: string, brief: string) => ({ name, brief, folder: { kind: "auto" } });

test("a manager that delegates and ends its turn isn't reported until its workers are done", async () => {
  const s = makeServer();
  // A boss on Org above Team, which briefs Team's lead to start a worker.
  const org = await s.createSpace("Org");
  const top = await s.createSpace("Team", org.id);
  const boss = await s.startSpace(org);
  const lead = await s.startSpace(top);
  // The worker waits until cancelled, so the lead's delegation is still open when its turn ends.
  const delegate = `mcp start_worker ${JSON.stringify(worker("Task", "wait"))}`;
  await s.result(boss, "message_agent", { spaceId: top.id, text: delegate });
  const child = await until(
    () =>
      s.agents.list().find((x) => x.spaceId && x.spaceId !== top.id && x.spaceId !== org.id && x.state === "running"),
    "the worker",
  );
  await s.idle(lead);
  expect((await s.inboxOf(boss)).filter((e) => e.kind === "auto_report")).toEqual([]);

  // The worker is cancelled without reporting: no notice wakes the lead or the boss.
  await s.call(`/agents/sessions/${child.id}/cancel`, { method: "POST" });
  await s.idle(lead);
  await settle();
  expect((await s.inboxOf(lead)).filter((e) => e.kind === "auto_report")).toEqual([]);
  expect((await s.inboxOf(boss)).filter((e) => e.kind === "auto_report")).toEqual([]);
}, 30_000);

test("a worker reports to its parent space's agent, and gets no notice if it doesn't", async () => {
  const s = makeServer();
  const { lead: manager } = await s.spaceTeam();

  const started = await s.result(manager, "start_worker", worker("Helper", "say hi"));
  const child = started.sessionId as string;
  expect((await s.result(child, "whoami")).manager.sessionId).toBe(manager);
  // The child only echoed its brief: Meatspace posts no notice for it, which would start a turn of its own.
  await s.idle(child);
  await s.idle(manager);
  expect((await s.inboxOf(manager)).filter((e) => e.kind === "auto_report")).toEqual([]);

  // A worker that reports lands in its parent's queue, and gets no automatic report.
  const second = await s.result(manager, "start_worker", worker("Reporter", 'mcp report {"text":"all done"}'));
  const report = await until(
    async () => (await s.inboxOf(manager)).find((e) => e.from === second.sessionId),
    "the report",
  );
  expect(report).toMatchObject({ kind: "report", text: "all done" });
  await s.idle(second.sessionId);
  await s.idle(manager);
  expect((await s.inboxOf(manager)).filter((e) => e.about === second.sessionId)).toEqual([]);
}, 30_000);

test("a space's manager is the agent of the nearest space above it that has one", async () => {
  const s = makeServer();
  const top = await s.createSpace("Team");
  const middle = await s.createSpace("Middle", top.id);
  const deep = await s.createSpace("Deep", middle.id);
  const lead = await s.startSpace(top);
  const agent = await s.startSpace(deep);
  // Middle has no agent, so Deep reports past it.
  expect((await s.result(agent, "whoami")).manager.sessionId).toBe(lead);
  const middleAgent = await s.startSpace(middle);
  expect((await s.result(agent, "whoami")).manager.sessionId).toBe(middleAgent);
  // Moved under Home, nothing above it has an agent.
  await s.call(`/spaces/${deep.id}/move`, { method: "POST", body: { parentId: HOME_SPACE_ID } });
  expect((await s.result(agent, "whoami")).manager).toBeNull();
  expect((await s.tool(agent, "report", { text: "no one above" })).result.isError).toBe(true);
}, 30_000);

test("a child that crashes mid-turn sends its manager no notice", async () => {
  const s = makeServer();
  const { top, task, lead: manager } = await s.spaceTeam();

  // The child's crash takes down the shared agent process, maybe before the manager's turn ends.
  void s.ask(manager, `mcp start_worker ${JSON.stringify(worker("Crasher", "crash"))}`);
  const created = await until(
    () => s.agents.list().find((x) => x.spaceId && x.spaceId !== top.id && x.spaceId !== task.id),
    "the child",
  );
  const child = created.id;
  await until(() => s.state(child) === "dead", "the crash");
  await settle();
  expect((await s.inboxOf(manager)).filter((e) => e.kind === "auto_report")).toEqual([]);
}, 30_000);

test("a sleeping manager isn't woken by its child's crash", async () => {
  let now = 0;
  const s = makeServer(undefined, () => now);
  const { lead: manager, worker } = await s.spaceTeam();
  now = 60 * 60_000;
  await s.agents.wake(worker);
  await s.agents.sleepIdle(30 * 60_000);
  await until(() => s.state(manager) === "asleep");
  now = 0;

  void s.ask(worker, "crash");
  await until(() => s.state(worker) === "dead", "the crash");
  await settle();
  expect(s.state(manager)).toBe("asleep");
}, 30_000);

test("an agent messages a sibling space: it lands in its agent's queue", async () => {
  const s = makeServer();
  const { task, worker } = await s.spaceTeam();
  const sibling = await s.createSpace("Sibling", s.spaces.get(task.id).parentId as string);
  // A space with no agent yet, in a different mode than the caller's, isn't started by an agent's message.
  const other = await s.createSpace("Other mode", s.spaces.get(task.id).parentId as string);
  const patched = await s.call(`/spaces/${other.id}`, {
    method: "PATCH",
    body: { settings: { permissionMode: "plan" } },
  });
  expect(patched.status).toBe(200);
  expect((await s.tool(worker, "message_agent", { spaceId: other.id, text: "x" })).result.isError).toBe(true);
  expect(s.spaceAgents.of(other.id)).toBeUndefined();
  // Nor through app_api.
  const viaApi = await s.tool(worker, "app_api", {
    method: "POST",
    path: `/api/spaces/${other.id}/agent/prompt`,
    body: { text: "x" },
  });
  expect(JSON.stringify(viaApi.result)).toContain("only the user can start");
  expect(s.spaceAgents.of(other.id)).toBeUndefined();
  // In the caller's mode, it is started by the message.
  const { entryId: first } = await s.result(worker, "message_agent", { spaceId: sibling.id, text: "wake up" });
  const agent = (await until(() => s.spaceAgents.of(sibling.id), "the started agent")).id;
  await until(async () => (await s.inboxOf(agent)).find((e) => e.id === first), "the first message");
  await until(() => s.state(agent) === "idle", "its turn");
  const { entryId } = await s.result(worker, "message_agent", { spaceId: sibling.id, text: "hello there" });
  const entry = await until(async () => (await s.inboxOf(agent)).find((e) => e.id === entryId), "the message");
  expect(entry).toMatchObject({ from: worker, kind: "message", text: "hello there" });
  await until(() => s.agents.lastMessage(agent)?.includes("hello there"), "the message delivered");
  // Not to your own space, nor to one that isn't there.
  expect((await s.tool(worker, "message_agent", { spaceId: task.id, text: "me" })).result.isError).toBe(true);
  const missing = await s.tool(worker, "message_agent", { spaceId: "no-such-space", text: "x" });
  expect(missing.result.isError).toBe(true);
}, 30_000);

test("a message to a busy sibling waits in its queue, and inspecting its parent counts it", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam();
  const sibling = await s.createSpace("Sibling", top.id);
  const agent = await s.startSpace(sibling);
  expect((await s.prompt(agent, "wait")).status).toBe(202);
  await until(() => s.state(agent) === "running");

  const { entryId } = await s.result(worker, "message_agent", { spaceId: sibling.id, text: "when you're free" });
  const row = (await s.result(lead, "inspect_space")).children.find((c: { id: string }) => c.id === sibling.id);
  expect(row).toMatchObject({ state: "working", agent: { sessionId: agent, waitingInInbox: 1 } });
  expect((await s.inboxOf(agent)).find((e) => e.id === entryId)?.deliveredAt).toBeUndefined();

  await s.call(`/agents/sessions/${agent}/cancel`, { method: "POST" });
  await until(() => s.agents.lastMessage(agent)?.includes("when you're free"), "the message delivered");
}, 30_000);

test("any space and its children can be inspected, and any branch's summary read", async () => {
  // Without descriptions' background summaries, to see a branch summary written by reading it.
  const s = makeServer(undefined, undefined, undefined, undefined, { describeIdle: false });
  const { top, task, lead: manager, worker } = await s.spaceTeam();
  const other = await s.createSpace("Other");
  const docs = await s.call(`/spaces/${task.id}/docs/plan`, { method: "PUT", body: { text: "the plan" } });
  expect(docs.status).toBeLessThan(300);

  const inspected = await s.result(manager, "inspect_space");
  expect(inspected.space).toMatchObject({
    id: top.id,
    name: "Team",
    agent: expect.objectContaining({ sessionId: manager }),
  });
  expect(inspected.children).toEqual([
    expect.objectContaining({
      id: task.id,
      name: "Task",
      state: "idle",
      docs: ["plan"],
      summary: "",
      agent: expect.objectContaining({ sessionId: worker, state: "idle", waitingInInbox: 0 }),
    }),
  ]);
  // Any space can be inspected, e.g. a worker looking at its parent or another branch.
  expect((await s.result(worker, "inspect_space", { spaceId: top.id })).space.id).toBe(top.id);
  const elsewhere = await s.result(manager, "inspect_space", { spaceId: other.id });
  expect(elsewhere).toMatchObject({ space: { id: other.id, agent: null, docs: [] }, children: [] });
  expect((await s.tool(manager, "inspect_space", { spaceId: "no-such-space" })).result.isError).toBe(true);

  // Any branch's summary; once written, inspecting shows it as last written.
  expect((await s.result(manager, "branch_summary", { spaceId: other.id })).summary).toBe(
    "No activity in this branch yet.",
  );
  const summary = (await s.result(manager, "branch_summary", { spaceId: task.id })).summary;
  expect(summary).toMatch(/^summary of /);
  expect((await s.result(manager, "inspect_space")).children[0].summary).toBe(summary);
  expect((await s.tool(worker, "report", { text: "" })).result.isError).toBe(true);
}, 30_000);

test("a message sent while a turn runs waits in the inbox, and goes when the turn ends", async () => {
  const s = makeServer();
  const agent = await s.startSpace(await s.createSpace("A"));
  await s.prompt(agent, "wait");
  await until(() => s.state(agent) === "running");
  const send = (text: string, queue?: boolean) =>
    s.call(`/agents/sessions/${agent}/prompt`, { method: "POST", body: { text, ...(queue ? { queue } : {}) } });
  expect((await send("refused")).status).toBe(409);
  const first = (await (await send("first", true)).json()) as { kind: string };
  expect(first.kind).toBe("user");
  await s.call(`/agents/sessions/${agent}/cancel`, { method: "POST" });
  // Delivered as the user wrote it.
  await until(() => s.agents.lastMessage(agent) === "echo: first", "the queued message's reply");
  expect((await s.inboxOf(agent)).filter((e) => !e.deliveredAt)).toEqual([]);
});

test("an entry arriving while Claude Code is in a turn of its own waits for that turn's end, then gets a turn of its own (task 302)", async () => {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  // Claude Code starts a turn by itself (its hook asks for the briefing); we haven't seen it start.
  await s.agents.autonomousBriefing(manager);
  await s.result(worker, "report", { text: "done" });
  await settle();
  // Delivered now, the prompt would be folded into that turn and never handled.
  expect((await s.inboxOf(manager)).filter((e) => e.deliveredAt)).toHaveLength(0);
  // Its Stop hook fires: the entry gets its own turn.
  s.agents.autonomousTurnStopped(manager);
  await until(async () => (await s.inboxOf(manager)).some((e) => e.deliveredAt), "the report is delivered");
});

// A turn Claude Code started itself that dies (usage limit, API error) fires no Stop hook (task 407).

/** `manager` in such a turn, with a report waiting for it: its start hook fired, and nothing else came. */
async function diedInOwnTurn() {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  await s.agents.autonomousBriefing(manager);
  await s.result(worker, "report", { text: "done" });
  await settle();
  const delivered = async () => (await s.inboxOf(manager)).some((e) => e.deliveredAt);
  expect(await delivered()).toBe(false);
  return { s, manager, delivered };
}

test("the StopFailure hook ends a turn of Claude Code's own that died, delivering what waited", async () => {
  const { s, manager, delivered } = await diedInOwnTurn();
  await s.result(manager, "turn_stopped", { error: "rate_limit" });
  await until(delivered, "the report is delivered");
});

test("with no end signal at all, sleeping and the next retry deliver what waited", async () => {
  const { s, delivered } = await diedInOwnTurn();
  await s.agents.sleepIdle(0);
  await s.chain.retry();
  await until(delivered, "the report is delivered");
});

// Steering (task 314): a message goes into the turn that's running, instead of waiting for its end.

test("message_agent with steer goes into the running turn; without it, it waits for the turn's end", async () => {
  const s = makeServer();
  const { top, lead: manager, worker } = await s.spaceTeam();
  expect((await s.prompt(manager, "wait")).status).toBe(202);
  await until(() => s.state(manager) === "running");

  await s.result(worker, "message_agent", { spaceId: top.id, text: "plain" });
  expect((await s.inboxOf(manager)).map((e) => [e.text, e.deliveredAt])).toEqual([["plain", undefined]]);

  const { entryId } = await s.result(worker, "message_agent", { spaceId: top.id, text: "change course", steer: true });
  await until(async () => (await s.inboxOf(manager)).find((e) => e.id === entryId)?.deliveredAt, "the steer");
  const steered = (await s.activityOf(manager)).find((e) => e.type === "prompt" && e.steering);
  expect(steered).toMatchObject({ steering: true, text: expect.stringContaining("change course") });
  // The steer ended the wait; the queued one still goes after the turn, as a turn of its own.
  await until(async () => (await s.inboxOf(manager)).find((e) => e.text === "plain")?.deliveredAt, "the queued one");
  await s.idle(manager);
  const prompts = (await s.activityOf(manager)).flatMap((e) => (e.type === "prompt" ? [e] : []));
  expect(prompts.filter((e) => !e.steering && e.text.includes("plain"))).toHaveLength(1);
  expect(prompts.filter((e) => !e.steering && e.text.includes("change course"))).toHaveLength(0);
}, 30_000);

test("message_agent with steer to an idle agent is a normal prompt", async () => {
  const s = makeServer();
  const { top, lead: manager, worker } = await s.spaceTeam();
  await s.result(worker, "message_agent", { spaceId: top.id, text: "hello there", steer: true });
  await until(async () => (await s.inboxOf(manager)).every((e) => e.deliveredAt), "delivery");
  await s.idle(manager);
  expect(s.agents.lastMessage(manager)).toContain("hello there");
  expect((await s.activityOf(manager)).some((e) => e.type === "prompt" && e.steering)).toBe(false);
}, 30_000);

test("Send now on a queued message steers it into the running turn", async () => {
  const s = makeServer();
  const { top, lead: manager } = await s.spaceTeam();
  expect((await s.prompt(manager, "wait")).status).toBe(202);
  await until(() => s.state(manager) === "running");
  const queued = await s.call(`/spaces/${top.id}/agent/prompt`, { method: "POST", body: { text: "actually, stop" } });
  const { id } = (await queued.json()) as { id: string };
  expect(await s.inboxOf(manager)).toHaveLength(1);

  const res = await s.call(`/spaces/${top.id}/agent/queue/${id}/send-now`, { method: "POST" });
  expect(res.status).toBe(204);
  await s.idle(manager);
  expect(s.agents.lastMessage(manager)).toContain("steered: actually, stop");
  expect((await s.inboxOf(manager)).find((e) => e.id === id)?.deliveredAt).toBeTruthy();
  expect((await s.activityOf(manager)).some((e) => e.type === "prompt" && e.steering)).toBe(true);
}, 30_000);

test("the app API's prompt with steer goes into the running turn without queuing", async () => {
  const s = makeServer();
  const { top, lead: manager } = await s.spaceTeam();
  expect((await s.prompt(manager, "wait")).status).toBe(202);
  await until(() => s.state(manager) === "running");
  const res = await s.call(`/spaces/${top.id}/agent/prompt`, { method: "POST", body: { text: "now", steer: true } });
  expect(res.status).toBe(202);
  await s.idle(manager);
  expect(s.agents.lastMessage(manager)).toContain("steered: now");
  expect(await s.inboxOf(manager)).toEqual([]);
}, 30_000);

test("Send now on a message that's no longer waiting is refused", async () => {
  const s = makeServer();
  const { top } = await s.spaceTeam();
  const res = await s.call(`/spaces/${top.id}/agent/queue/nope/send-now`, { method: "POST" });
  expect(res.status).toBe(404);
});

test("a fast message that waits for the agent still runs at low effort when delivered (task 428)", async () => {
  const s = makeServer();
  writeFileSync(join(s.dirs.transcripts, "effort"), "");
  const { worker } = await s.spaceTeam();
  const running = s.ask(worker, "wait");
  await until(() => s.state(worker) === "running");
  await s.chain.fromUser(worker, "effort", { queue: true, fast: true });
  await s.agents.cancel(worker);
  await running;
  await until(() => s.agents.lastMessage(worker)?.includes("effort low"), "the fast turn");
});
