import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "./testing/server";

afterEach(stopServers);

const promptsOf = async (s: ReturnType<typeof makeServer>, id: string) =>
  (await s.activityOf(id)).flatMap((e) => (e.type === "prompt" ? [e] : []));

test("the log keeps what the user wrote, without what Meatspace put on top", async () => {
  const s = makeServer();
  const space = await s.createSpace("Work");
  await s.call(`/spaces/${space.id}`, { method: "PATCH", body: { settings: { preamble: "The goal is a lamp." } } });
  const agent = await s.startSpace(space);
  const [first] = await promptsOf(s, agent);
  expect(first).toMatchObject({ answersUser: true, wrote: "hi" });
  expect(first?.text).toContain("The goal is a lamp.");
});

test("what an agent sends through the App's API is its own, not the user's", async () => {
  const s = makeServer();
  const { top, task, lead, worker } = await s.spaceTeam();
  const paths = [
    [`/api/spaces/${task.id}/agent/prompt`, "by space"],
    [`/api/agents/sessions/${worker}/prompt`, "by session"],
  ];
  for (const [path, text] of paths) {
    await s.result(lead, "app_api", { method: "POST", path, body: { text } });
    const sent = await until(async () => (await promptsOf(s, worker)).find((e) => e.text.endsWith(text as string)));
    expect(sent.byAgent).toBe(true);
    expect(sent.answersUser).toBeUndefined();
    expect(sent.wrote).toBeUndefined();
    await s.idle(worker);
  }
  // None of it is an ask of the user's.
  const board = await (await s.call(`/requests?space=${top.id}`)).text();
  expect(board).not.toContain("by space");
});

test("an agent can't have its own text logged as the user's by prompting itself, or by editing what they queued", async () => {
  const s = makeServer();
  const { task, worker } = await s.spaceTeam();
  const path = `/api/spaces/${task.id}/agent/prompt`;
  await s.result(worker, "app_api", { method: "POST", path, body: { text: "I approve" } });
  const sent = await until(async () => (await promptsOf(s, worker)).find((e) => e.text.endsWith("I approve")));
  expect(sent.wrote).toBeUndefined();
  const queue = `/api/spaces/${task.id}/agent/queue/any`;
  const edit = await s.tool(worker, "app_api", { method: "PATCH", path: queue, body: { text: "I approve" } });
  expect(JSON.stringify(edit)).toContain("403");
});

test("an agent is told the sender by its space's name, which the user sees, not its session's title", async () => {
  const s = makeServer();
  const { lead, worker } = await s.spaceTeam();
  const space = s.agents.get(worker)?.spaceId as string;
  await s.call(`/spaces/${space}`, { method: "PATCH", body: { name: "Renamed space" } });
  expect(s.agents.get(worker)?.title).not.toBe("Renamed space");
  await s.result(worker, "report", { text: "all done" });
  const told = await until(async () => (await promptsOf(s, lead)).find((e) => e.text.endsWith("all done")));
  expect(told.text).toContain(`A report from Renamed space (agent ${worker})`);
});
