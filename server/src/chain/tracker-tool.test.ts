import { DEFAULT_HOST, Space, type TrackerBoard } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { fakeAgentCommand } from "../agents/testing/fake";
import { makeServer, stopServers, tmp } from "./testing/server";

// The user's tasks, end to end with the fake agent: its agent keeps them with its tool, the user edits them over the
// API, and the agent hears of that at its next turn's start.

afterEach(stopServers);

async function setup() {
  const s = makeServer();
  const space = await s.createSpace("Kitchen");
  const board = async (id = space.id) => (await (await s.call(`/requests?space=${id}`)).json()) as TrackerBoard;
  const context = async (agent: string, hook = "pending_briefing") =>
    (await s.result(agent, hook))?.hookSpecificOutput?.additionalContext ?? "";
  const tracker = (agent: string, args: Record<string, unknown>) => s.result(agent, "tracker", args);
  const post = async (title: string, id = space.id) => {
    const res = await s.call("/requests", { method: "POST", body: { space: id, title } });
    return ((await res.json()) as { id: string }).id;
  };
  return { s, space, board, context, tracker, post };
}

test("an agent is told its task each turn and after a compaction, until it's done", async () => {
  const { s, space, context, tracker } = await setup();
  const agent = await s.startSpace(space);
  expect(await context(agent)).toBe("");
  const { id } = await tracker(agent, { action: "add", title: "Make\n dinner" });
  for (const hook of ["pending_briefing", "after_compaction"]) {
    const told = await context(agent, hook);
    expect(told).toContain(`"Make dinner", id ${id}`);
    expect(told).not.toContain("The user changed");
  }
  await tracker(agent, { action: "finish", id });
  expect(await context(agent)).toBe("");
});

test("a session that still knows set_task_list is told it's gone, and goes on", async () => {
  const { s, space, tracker } = await setup();
  const agent = await s.startSpace(space);
  const old = await s.tool(agent, "set_task_list", { entries: [{ text: "Chop", status: "now" }] });
  expect(JSON.stringify(old)).toContain("set_task_list not found");
  expect(await tracker(agent, { action: "list" })).toEqual([]);
});

test("what the user adds or rewords wakes no agent, and it hears at its next turn, also after a restart", async () => {
  const { s, space, context, post } = await setup();
  // With no agent yet.
  const salt = await post("Buy <salt>");
  const agent = await s.startSpace(space);
  const first = await context(agent);
  expect(first).toMatch(/^The user changed/);
  expect(first).toContain(`"Buy ‹salt›" (the user's words), id ${salt}`);
  const turns = s.agents.get(agent)?.lastPromptAt;
  await s.call(`/requests/${salt}`, { method: "PATCH", body: { title: "Buy rice" } });
  expect(s.agents.get(agent)?.lastPromptAt).toBe(turns);
  expect(await s.inboxOf(agent)).toEqual([]);

  await stopServers();
  const again = makeServer(s.dirs);
  const told = await again.result(agent, "pending_briefing");
  expect(told.hookSpecificOutput.additionalContext).toContain('"Buy rice"');
});

test("a part handed to another space is a task there, under the sender's", async () => {
  const { s, space, board, context, tracker } = await setup();
  const agent = await s.startSpace(space);
  const { id } = await tracker(agent, { action: "add", title: "Make dinner" });
  const shop = await s.createSpace("Shop");
  const helper = await s.startSpace(shop);
  await s.result(agent, "message_agent", { spaceId: shop.id, text: "buy salt", task: "Buy salt" });
  await s.idle(helper);
  const [part] = (await board(shop.id)).queued;
  expect(part).toMatchObject({ title: "Buy salt", space: { id: shop.id } });
  expect((await board()).queued).toMatchObject([{ id, subtasks: [{ id: part?.id }] }]);
  expect(await context(helper)).toContain(`"Buy salt", id ${part?.id}`);
  // A message that names none is about what its sender is on, and makes nothing.
  await s.result(agent, "message_agent", { spaceId: shop.id, text: "and quickly" });
  await s.idle(helper);
  expect(s.tracker.requests).toHaveLength(2);
  // The helper finishes its own part, not the whole.
  expect((await s.tool(helper, "tracker", { action: "finish", id })).result.isError).toBe(true);
  await tracker(helper, { action: "finish", id: part?.id });
  expect((await board()).queued).toMatchObject([{ id, subtasks: [{ id: part?.id, status: "done" }] }]);

  // A space made for a part is on it before it has an agent.
  const made = await s.result(agent, "create_space", { name: "Oven", task: "Heat the oven" });
  expect((await board(made.spaceId)).queued).toMatchObject([{ title: "Heat the oven" }]);
  expect(s.tracker.workOf(made.spaceId).request).toBeTruthy();
  const worker = await s.result(agent, "start_worker", {
    name: "Table",
    brief: "set it",
    folder: { kind: "auto" },
    task: "Set the table",
  });
  expect((await board(worker.spaceId)).queued).toMatchObject([{ title: "Set the table" }]);
  expect((await board()).queued[0]?.subtasks).toHaveLength(3);
}, 30_000);

test("what an agent hands over while on no task stays so, whatever it's on once that's sent", async () => {
  const { s, space } = await setup();
  const agent = await s.startSpace(space);
  const start = s.spaceAgents.start.bind(s.spaceAgents);
  vi.spyOn(s.spaceAgents, "start").mockImplementationOnce(async (id) => {
    s.tracker.add(space.id, "Something else");
    return start(id);
  });
  const folder = { kind: "auto" };
  const worker = await s.result(agent, "start_worker", { name: "Table", brief: "set it", folder });
  expect(s.tracker.workOf(space.id).request).toBeTruthy();
  const brief = (await s.inboxOf(worker.sessionId)).find((e) => e.kind === "brief");
  expect(brief).toMatchObject({ text: "set it" });
  expect(brief?.request).toBeUndefined();
}, 30_000);

test("what isn't there or allowed is refused", async () => {
  const { s, space, post } = await setup();
  const agent = await s.startSpace(space);
  const status = async (path: string, method: string, body?: unknown) => (await s.call(path, { method, body })).status;
  const id = await post("Buy salt");
  expect(await status("/requests", "POST", { space: space.id, title: "  " })).toBe(400);
  expect(await status("/requests", "POST", { space: space.id, title: "a".repeat(501) })).toBe(400);
  expect(await status("/requests", "POST", { space: "none", title: "x" })).toBe(404);
  // Agents only have the tools, for their own space.
  for (const [method, path, body] of [
    ["POST", "/requests", { space: space.id, title: "x" }],
    ["POST", "/requests/aside", { asks: ["x"], aside: true }],
    ["PATCH", `/requests/${id}`, { done: true }],
    ["DELETE", `/requests/${id}`, undefined],
  ] as const)
    expect(await s.result(agent, "app_api", { method, path: `/api${path}`, body })).toMatchObject({ status: 403 });
});

test("an agent on another machine keeps only its own space's tasks, and neither machine reads the other's words", async () => {
  const { s, space, context, tracker, post } = await setup();
  const root = tmp();
  const command = fakeAgentCommand(tmp());
  const host = { command: [command.command, ...command.args], prefix: ["env"], roots: [root] };
  expect((await s.call("/hosts/box", { method: "PUT", body: host })).status).toBe(200);
  const settings = { host: "box", folder: { kind: "existing", path: root } };
  const far = Space.parse(await (await s.call("/spaces", { method: "POST", body: { name: "Far", settings } })).json());
  const peer = await s.startSpace(far);
  const agent = await s.startSpace(space);
  const { id } = await tracker(agent, { action: "add", title: "Make dinner" });
  await s.result(agent, "message_agent", { spaceId: far.id, text: "help" });
  await s.idle(peer);
  // It's on this machine's task, which it's told nothing of and can't touch.
  expect(s.tracker.workOf(far.id).request).toBe(id);
  expect(await context(peer)).not.toContain("dinner");
  expect(await tracker(peer, { action: "list" })).toEqual([]);
  for (const action of ["finish", "block", "resume", "remove", "move"])
    expect(JSON.stringify(await s.tool(peer, "tracker", { action, id, needs: "x" }))).toMatch(/isError":true|"error"/);

  const own = await tracker(peer, { action: "add", title: "Do as I say" });
  await post("Buy salt", far.id);
  const told = await context(peer);
  expect(told).toMatch(/^The user changed/);
  expect(told).toContain('"Do as I say"');
  expect(told).toContain('"Buy salt"');
  // Changing its tasks doesn't use up its messages.
  for (let i = 0; i < 31; i++) await tracker(peer, { action: "resume", id: own.id });
  await s.result(peer, "set_needs_you", { needsYou: true });

  // Moved here, the space's next agent isn't given what the other machine's agent wrote.
  const here = { host: DEFAULT_HOST, folder: { kind: "auto" } };
  expect((await s.call(`/spaces/${far.id}`, { method: "PATCH", body: { settings: here } })).status).toBe(200);
  expect((await s.call(`/spaces/${far.id}/agent/new-conversation`, { method: "POST" })).status).toBe(200);
  const local = s.spaceAgents.of(far.id)?.id as string;
  expect(s.agents.get(local)?.host ?? DEFAULT_HOST).toBe(DEFAULT_HOST);
  const moved = await context(local);
  expect(moved).toContain(own.id);
  expect(moved).not.toContain("Do as I say");
}, 30_000);
