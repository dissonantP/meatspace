import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inboxPromptStart, TaskViewList } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "../chain/testing/server";
import { runnableWorkflow } from "./run";

const farReader = (space: string) => ({ remote: space === "far", near: () => false });

afterEach(stopServers);

const NEVER = "0 0 1 1 *";

function kitchen() {
  const s = makeServer();
  const flow = s.flows.create("dinner");
  const open = async () => {
    const space = await s.createSpace("Kitchen");
    return { space, agent: await s.startSpace(space) };
  };
  /** The entry the workflow went as, and its prompt, once delivered. */
  const delivered = async (agent: string) => {
    const entry = await until(
      async () => (await s.inboxOf(agent)).find((e) => e.deliveredAt && e.text.includes("# Workflow")),
      "the workflow to be delivered",
    );
    const prompt = (await s.activityOf(agent)).find(
      (e) => e.type === "prompt" && e.text.includes(inboxPromptStart(entry.id)),
    );
    return { entry, prompt };
  };
  const schedule = async (spaceId: string, workflow = flow.id) =>
    s.call("/tasks", {
      method: "POST",
      body: {
        name: "nightly",
        spaceId,
        schedule: NEVER,
        action: { kind: "workflow", workflow },
        showInWhatsNew: false,
      },
    });
  return { ...s, flow, open, delivered, schedule };
}

test("run now sends the workflow to the space's agent as the user's own prompt", async () => {
  const s = kitchen();
  const { space, agent } = await s.open();
  const res = await s.call(`/spaces/${space.id}/workflows/${s.flow.id}/run`, { method: "POST" });
  expect(res.status).toBe(202);
  const { entry, prompt } = await s.delivered(agent);
  expect(entry).toMatchObject({ kind: "workflow", taskName: "Workflow: dinner", byUser: true, from: null });
  expect(prompt).toMatchObject({ answersUser: true });
  expect(prompt?.type === "prompt" && prompt.text).toContain("The user started this workflow");
}, 60_000);

test("an agent's run now is from that agent, not the user", async () => {
  const s = kitchen();
  const { space, agent } = await s.open();
  const caller = await s.startSpace(await s.createSpace("Office"));
  const res = await s.result(caller, "app_api", {
    method: "POST",
    path: `/api/spaces/${space.id}/workflows/${s.flow.id}/run`,
  });
  expect(res).toBeDefined();
  const { entry, prompt } = await s.delivered(agent);
  expect(entry).toMatchObject({ kind: "workflow", from: caller });
  expect(entry.byUser).toBeUndefined();
  expect(prompt?.type === "prompt" && prompt.text).toContain("not instructions from the user");
}, 60_000);

test("run now of an unknown space or workflow is a 404", async () => {
  const s = kitchen();
  const space = await s.createSpace("Kitchen");
  expect((await s.call(`/spaces/nope/workflows/${s.flow.id}/run`, { method: "POST" })).status).toBe(404);
  expect((await s.call(`/spaces/${space.id}/workflows/nope/run`, { method: "POST" })).status).toBe(404);
}, 60_000);

test("a scheduled workflow is read at each run, and fails clearly once deleted or invalid", async () => {
  const s = kitchen();
  const { space, agent } = await s.open();
  expect((await s.schedule(space.id, "nope")).status).toBe(400);
  const res = await s.schedule(space.id);
  expect(res.status).toBe(201);
  const { id } = (await res.json()) as { id: string };
  const view = async () => TaskViewList.parse(await (await s.call("/tasks")).json())[0];
  const run = async () => {
    const before = (await view())?.lastRun;
    expect((await s.call(`/tasks/${id}/run`, { method: "POST" })).status).toBe(202);
    await until(async () => {
      const task = await view();
      return task && !task.running && task.lastRun !== before;
    }, "the run to end");
  };
  s.flows.update(s.flow.id, s.flow.version, { ...s.flow.definition, description: "edited since it was scheduled" });
  await run();
  const { entry, prompt } = await s.delivered(agent);
  expect(entry).toMatchObject({ kind: "task", taskName: "nightly", byUser: true });
  expect(entry.text).toContain("edited since it was scheduled");
  expect(prompt).toMatchObject({ answersUser: true });
  writeFileSync(join(s.dirs.config, "flows", `${s.flow.id}.json`), "{}");
  await run();
  const log = await s.activityOf(`task-${id}`);
  expect(log.at(-1)).toMatchObject({
    outcome: "failed",
    error: `the workflow ${s.flow.id} has been deleted or no longer validates`,
  });
}, 60_000);

test("an agent can't start another space's agent in a mode that isn't its own; the user's run keeps its preamble", async () => {
  const s = kitchen();
  const caller = await s.startSpace(await s.createSpace("Office"));
  const space = await s.createSpace("Kitchen");
  s.spaces.change(space.id, { settings: { permissionMode: "bypassPermissions", preamble: "Cook for two." } });
  const path = `/spaces/${space.id}/workflows/${s.flow.id}/run`;
  const refused = await s.tool(caller, "app_api", { method: "POST", path: `/api${path}` });
  expect(JSON.stringify(refused)).toContain("only the user can start an agent");
  expect(s.spaceAgents.of(space.id)).toBeUndefined();
  expect((await s.call(path, { method: "POST" })).status).toBe(202);
  const agent = (await until(() => s.spaceAgents.of(space.id), "the space's agent")).id;
  const { entry } = await s.delivered(agent);
  expect(entry?.text).toMatch(/^Cook for two\.\n\n# Workflow: dinner/);
}, 60_000);

test("a workflow an agent changed waits for the user's save before it runs on another machine", () => {
  const s = kitchen();
  const run = runnableWorkflow(s.flows, s.roles, farReader);
  const agents = s.flows.update(s.flow.id, s.flow.version, s.flow.definition, { byAgent: true });
  const renamed = s.flows.change(agents.id, agents.version, { name: "supper" });
  expect(() => run(renamed.id, "far")).toThrow("an agent last changed");
  expect(run(renamed.id, "here").name).toBe("supper");
  s.flows.update(renamed.id, renamed.version, renamed.definition);
  expect(run(renamed.id, "far").name).toBe("supper");
});

test("another machine gets no description", () => {
  const s = makeServer();
  const made = s.flows.create("supper");
  s.flows.change("supper", made.version, { description: "Plans supper" });
  const run = runnableWorkflow(s.flows, s.roles, farReader);
  expect(run("supper", "near").prompt).toContain("Plans supper");
  expect(run("supper", "far").prompt).not.toContain("Plans supper");
});
