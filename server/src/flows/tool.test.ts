import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers } from "../chain/testing/server";

afterEach(stopServers);

test("an agent gets a workflow's instructions by name, and the list without one", async () => {
  const { flows, createSpace, startSpace, tool, result } = makeServer();
  flows.create("dinner");
  const agent = await startSpace(await createSpace("Kitchen"));
  expect(await result(agent, "get_workflow")).toEqual([{ id: "dinner", name: "dinner" }]);
  const followed = await tool(agent, "get_workflow", { workflow: "dinner" });
  expect(followed.result.content[0].text).toMatch(/^# Workflow: dinner\n/);
  expect((await tool(agent, "get_workflow", { workflow: "nope" })).result.isError).toBe(true);
}, 60_000);
