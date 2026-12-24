import { SpaceWorkflows } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "../chain/testing/server";

afterEach(stopServers);

const NEVER = "0 0 1 1 *";

async function kitchen() {
  const s = makeServer();
  const space = await s.createSpace("Kitchen");
  const usedBy = async (spaceId = space.id) =>
    SpaceWorkflows.parse(await (await s.call(`/spaces/${spaceId}/workflows`)).json());
  const ids = async (spaceId?: string) => (await usedBy(spaceId)).map((u) => u.id);
  const schedule = async (workflow: string) => {
    const action = { kind: "workflow", workflow };
    const body = { name: workflow, spaceId: space.id, schedule: NEVER, action, showInWhatsNew: false };
    const res = await s.call("/tasks", { method: "POST", body });
    return ((await res.json()) as { id: string }).id;
  };
  const run = (workflow: string) => s.call(`/spaces/${space.id}/workflows/${workflow}/run`, { method: "POST" });
  return { ...s, space, usedBy, ids, schedule, run };
}

test("a space uses none until one is run, scheduled or made there, and only that space", async () => {
  const s = await kitchen();
  for (const name of ["cook", "clean", "shop", "idle"]) s.flows.create(name);
  expect(await s.ids()).toEqual([]);
  expect((await s.run("cook")).status).toBe(202);
  await s.schedule("clean");
  const made = await s.call("/flows", { method: "POST", body: { name: "bake", space: s.space.id } });
  expect(made.status).toBe(201);
  expect(await s.usedBy()).toEqual([
    { id: "bake", scheduled: false },
    { id: "clean", scheduled: true },
    { id: "cook", scheduled: false },
  ]);
  expect(await s.ids((await s.createSpace("Office")).id)).toEqual([]);
  expect((await s.call("/spaces/nope/workflows")).status).toBe(404);
  // A made-up space is no use of anything.
  expect((await s.call("/flows", { method: "POST", body: { name: "fry", space: "constructor" } })).status).toBe(201);
}, 60_000);

test("what the space's agent fetches, types or makes counts", async () => {
  const s = await kitchen();
  s.flows.create("cook");
  s.flows.create("clean");
  const agent = await s.startSpace(s.space);
  await s.result(agent, "app_api", { method: "POST", path: "/api/flows", body: { name: "bake" } });
  await s.tool(agent, "get_workflow", { workflow: "cook" });
  await s.tool(agent, "pending_briefing", { prompt: "/clean the oven" });
  expect(await s.ids()).toEqual(["bake", "clean", "cook"]);
}, 60_000);

test("renaming keeps a use, deleting drops it, and removing takes it off until it's scheduled or run again", async () => {
  const s = await kitchen();
  const cook = s.flows.create("cook");
  await s.run("cook");
  s.flows.change(cook.id, cook.version, { name: "dinner" });
  expect(await s.ids()).toEqual(["cook"]);

  expect((await s.call(`/spaces/${s.space.id}/workflows/cook`, { method: "DELETE" })).status).toBe(204);
  expect(await s.ids()).toEqual([]);

  const task = await s.schedule("cook");
  await s.call(`/spaces/${s.space.id}/workflows/cook`, { method: "DELETE" });
  expect(await s.usedBy()).toEqual([{ id: "cook", scheduled: true }]);
  // Unscheduled without ever having run.
  await s.call(`/tasks/${task}`, { method: "DELETE" });
  expect(await s.ids()).toEqual([]);

  await s.run("cook");
  const now = s.flows.get("cook");
  s.flows.delete("cook", now.version);
  s.flows.create("cook");
  expect(await s.ids()).toEqual([]);
}, 60_000);

test("a schedule's run stays a use once the schedule is gone", async () => {
  const s = await kitchen();
  s.flows.create("cook");
  const task = await s.schedule("cook");
  expect((await s.call(`/tasks/${task}/run`, { method: "POST" })).status).toBe(202);
  await until(() => s.flows.uses.of(s.space.id).includes("cook"), "the run to be recorded");
  await s.call(`/tasks/${task}`, { method: "DELETE" });
  expect(await s.ids()).toEqual(["cook"]);
}, 60_000);
