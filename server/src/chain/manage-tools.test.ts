import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "./testing/server";

afterEach(stopServers);

const failed = async (s: ReturnType<typeof makeServer>, id: string, name: string, args: unknown) => {
  const { result } = await s.tool(id, name, args);
  expect(result.isError).toBe(true);
  return result.content[0].text as string;
};

test("a manager sleeps, wakes and cancels the agents below it, with small results", async () => {
  const s = makeServer();
  const { top, task, lead, worker } = await s.spaceTeam();

  const slept = await s.result(lead, "sleep_agent", { spaceId: task.id });
  expect(slept).toEqual({ spaceId: task.id, state: "idle" });
  await until(() => s.agents.get(worker)?.state === "asleep", "the worker asleep");
  expect(await s.result(lead, "wake_agent", { spaceId: task.id })).toEqual({ spaceId: task.id, state: "idle" });
  expect(s.agents.get(worker)?.state).toBe("idle");

  expect((await s.prompt(worker, "wait")).status).toBe(202);
  await until(() => s.state(worker) === "running");
  expect(await failed(s, lead, "sleep_agent", { spaceId: task.id })).toContain("busy");
  await s.result(lead, "cancel_turn", { spaceId: task.id });
  await until(() => s.state(worker) === "idle");

  // Only spaces below the caller's: not its own, and not its manager's or others'.
  expect(await failed(s, lead, "sleep_agent", { spaceId: top.id })).toContain("own space");
  expect(await failed(s, worker, "sleep_agent", { spaceId: top.id })).toContain("isn't below yours");
  expect(await failed(s, worker, "cancel_turn", { spaceId: top.id })).toContain("isn't below yours");
  expect(await failed(s, worker, "wake_agent", { spaceId: top.id })).toContain("isn't below yours");
}, 30_000);

test("create_space makes an agentless space below the caller's, whose preamble goes on its first message", async () => {
  const s = makeServer();
  const { top, task, lead, worker } = await s.spaceTeam();

  const made = await s.result(lead, "create_space", {
    name: "Chore",
    description: "does a chore",
    preamble: "You are a chore doer.",
  });
  const space = s.spaces.get(made.spaceId);
  expect(space.parentId).toBe(top.id);
  expect(space.settings.description).toBe("does a chore");
  expect(s.spaceAgents.of(made.spaceId)).toBeUndefined();

  // Below its own space or below one of its descendants only.
  const deeper = await s.result(lead, "create_space", { name: "Deeper", parentId: task.id });
  expect(s.spaces.get(deeper.spaceId).parentId).toBe(task.id);
  expect(await failed(s, worker, "create_space", { name: "Up", parentId: top.id })).toContain("isn't yours");

  await s.result(lead, "message_agent", { spaceId: made.spaceId, text: "go" });
  const agent = await until(() => s.spaceAgents.of(made.spaceId), "its agent");
  await until(async () => (await s.inboxOf(agent.id)).length > 0, "the message");
  expect((await s.inboxOf(agent.id))[0]?.text).toBe("You are a chore doer.\n\ngo");
  expect(s.spaces.get(made.spaceId).settings.preamble ?? null).toBeNull();
}, 30_000);

test("delete_space closes a space below the caller's, with its subtree, and nothing else", async () => {
  const s = makeServer();
  const { top, task, lead, worker } = await s.spaceTeam();

  expect(await failed(s, worker, "delete_space", { spaceId: top.id })).toContain("isn't below yours");
  expect(await failed(s, lead, "delete_space", { spaceId: top.id })).toContain("own space");
  expect(await s.result(lead, "delete_space", { spaceId: task.id })).toEqual({ deleted: 1 });
  expect(s.spaces.has(task.id)).toBe(false);
  expect(s.agents.get(worker)).toBeUndefined();
  expect(s.spaces.has(top.id)).toBe(true);
}, 30_000);
