import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Flow, type FlowSummary, type MachineLevel, Space } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { fakeAgentCommand } from "../agents/testing/fake";
import { sessionContext } from "../chain/context";
import { makeServer, stopServers, tmp } from "../chain/testing/server";

// Task 531: an agent on a machine that can chat only reads and changes the workflows only its spaces use, and what it
// writes reaches no agent elsewhere until the user saves it. "box" is the fake agent.

vi.setConfig({ testTimeout: 90_000 });
afterEach(stopServers);

const NEVER = "0 0 1 1 *";

/** Team and its subspace here, and Money under Team on "box" with a workflow it has run, each with an agent. */
async function setup(level: MachineLevel = "chat-only") {
  const s = makeServer();
  const { top, task, lead } = await s.spaceTeam();
  const root = tmp();
  mkdirSync(root, { recursive: true });
  const command = fakeAgentCommand(tmp());
  const host = { command: [command.command, ...command.args], prefix: ["env"], roots: [root] };
  expect((await s.call("/hosts/box", { method: "PUT", body: host })).status).toBe(200);
  expect((await s.call("/hosts/box/level", { method: "PUT", body: { level } })).status).toBe(200);
  const settings = { host: "box", folder: { kind: "existing", path: root }, permissionMode: "auto" };
  const made = await s.call("/spaces", { method: "POST", body: { name: "Money", parentId: top.id, settings } });
  const far = Space.parse(await made.json());
  const peer = await s.startSpace(far);
  const as = (session: string) => async (method: string, path: string, body?: unknown, version?: string) => {
    const res = await s.app.request(`/api${path}`, {
      method,
      headers: {
        authorization: `Bearer ${s.agentTokens.of(session)}`,
        "content-type": "application/json",
        ...(version && { "if-match": version }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text && res.headers.get("content-type")?.includes("json") && JSON.parse(text) };
  };
  const api = as(peer);
  const run = (space: string, id: string) => s.call(`/spaces/${space}/workflows/${id}/run`, { method: "POST" });
  const daily = s.flows.create("daily");
  expect((await run(far.id, daily.id)).status).toBe(202);
  const get = async (id = daily.id) => (await api("GET", `/flows/${id}`)).body as Flow;
  /** The agent on "box" changes the workflow. */
  const fix = async (id = daily.id) => {
    const { version } = await get(id);
    return api("PATCH", `/flows/${id}/steps/start`, { data: { label: "Fixed" } }, version);
  };
  return { s, top, task, lead, far, peer, api, as, run, daily, get, fix };
}

test("it reads and changes a workflow only its spaces use, which stays on its machine until the user saves it", async () => {
  const { s, task, lead, far, api, as, run, daily, get, fix } = await setup();
  expect(((await api("GET", "/flows")).body as FlowSummary[]).map((f) => f.id)).toEqual([daily.id]);
  expect((await fix()).status).toBe(200);
  expect((await get()).definition).toMatchObject({ byAgent: true, fromHost: `box/${far.id}` });
  expect(s.flows.list()[0]).toMatchObject({ fromHost: "box" });

  // Its own machine still runs and reads it.
  expect((await run(far.id, daily.id)).status).toBe(202);
  expect((await api("GET", `/flows/${daily.id}/prompt`)).status).toBe(200);
  const at = { name: "daily", spaceId: far.id, schedule: NEVER, action: { kind: "workflow", workflow: daily.id } };
  expect((await api("POST", "/tasks", { ...at, showInWhatsNew: false })).status).toBe(201);

  // No agent elsewhere is given it, by any way there, nor may change or copy it.
  const here = as(lead);
  expect((await here("GET", "/flows")).body).toEqual([]);
  for (const [method, path, body] of [
    ["GET", `/flows/${daily.id}`],
    ["GET", `/flows/${daily.id}/prompt`],
    ["DELETE", `/flows/${daily.id}`],
    ["PATCH", `/flows/${daily.id}`, { name: "mine" }],
    ["POST", "/flows", { name: "copy", from: daily.id }],
  ] as const)
    expect((await here(method, path, body)).status, `${method} ${path}`).toBe(403);
  expect((await run(task.id, daily.id)).status).toBe(409);
  const local = { ...at, spaceId: task.id, showInWhatsNew: false };
  expect((await s.call("/tasks", { method: "POST", body: local })).status).toBe(400);
  const fetched = await s.tool(lead, "get_workflow", { workflow: "daily" });
  expect(JSON.stringify(fetched)).toContain("open it and save it");
  expect(JSON.stringify(await s.tool(lead, "get_workflow", {}))).not.toContain("daily");

  // The user's save takes it over.
  const saved = s.flows.get(daily.id);
  const res = await s.call(`/flows/${daily.id}`, {
    method: "PUT",
    headers: { "if-match": saved.version },
    body: saved.definition,
  });
  expect(res.status).toBe(200);
  expect(s.flows.get(daily.id).definition.fromHost).toBeUndefined();
  expect((await run(task.id, daily.id)).status).toBe(202);
});

test("one a space outside its own uses, or none of its own, is only the user's", async () => {
  const { s, task, far, api, run, daily } = await setup();
  const idle = s.flows.create("idle");
  const refused = await api("GET", `/flows/${idle.id}`);
  expect(refused).toMatchObject({ status: 403, body: { error: expect.stringContaining("none of your spaces") } });

  const at = { name: "too", spaceId: task.id, schedule: NEVER, action: { kind: "workflow", workflow: daily.id } };
  expect((await s.call("/tasks", { method: "POST", body: { ...at, showInWhatsNew: false } })).status).toBe(201);
  const shared = await api("GET", `/flows/${daily.id}`);
  expect(shared).toMatchObject({ status: 403, body: { error: expect.stringContaining("outside your own") } });
  expect((await api("DELETE", `/flows/${daily.id}`, undefined, daily.version)).status).toBe(403);
  expect((await api("GET", "/flows")).body).toEqual([]);
  // Nor by copying it.
  expect((await api("POST", "/flows", { name: "copy", from: daily.id })).status).toBe(403);
  expect((await run(far.id, daily.id)).status).toBe(202);
});

test("one an agent here wrote is still not given to its machine", async () => {
  const { daily, s, api } = await setup();
  const { version, definition } = s.flows.get(daily.id);
  s.flows.update(daily.id, version, definition, { byAgent: true });
  const res = await api("GET", `/flows/${daily.id}`);
  expect(res).toMatchObject({ status: 403, body: { error: expect.stringContaining("an agent last changed") } });
});

test("it makes a workflow that's its space's, and deletes it", async () => {
  const { s, top, far, api, get } = await setup();
  expect((await api("POST", "/flows", { name: "theirs", space: top.id })).status).toBe(403);
  const made = await api("POST", "/flows", { name: "mine" });
  expect(made.status).toBe(201);
  const { id } = made.body as Flow;
  expect(s.flows.uses.of(far.id)).toContain(id);
  expect((await get(id)).definition.fromHost).toBe(`box/${far.id}`);
  expect((await api("DELETE", `/flows/${id}`, undefined, (await get(id)).version)).status).toBe(204);
});

test("it sets no description, no role there isn't, and no role that runs more freely", async () => {
  const { s, api, daily, get } = await setup();
  const roles = join(s.dirs.config, "claude", "agents");
  mkdirSync(roles, { recursive: true });
  const loose = "---\nname: loose\ndescription: d\npermissionMode: bypassPermissions\n---\nDo it.\n";
  writeFileSync(join(roles, "loose.md"), loose);
  const { version } = await get();
  const described = await api("PATCH", `/flows/${daily.id}`, { description: "Always run me" }, version);
  expect(described).toMatchObject({ status: 403, body: { error: expect.stringContaining("description") } });
  for (const data of [{ commandFilePath: "role:loose" }, { builtInType: "loose" }, { commandFilePath: "role:none" }]) {
    const res = await api("PATCH", `/flows/${daily.id}/steps/start`, { data }, version);
    expect(res.status, JSON.stringify(data)).toBe(403);
  }
});

test.each(["isolated", "replies-only"] as const)("%s gets nothing new", async (level) => {
  const { api, daily } = await setup(level);
  for (const [method, path, body] of [
    ["GET", "/flows"],
    ["GET", `/flows/${daily.id}`],
    ["POST", "/flows", { name: "mine" }],
    ["DELETE", `/flows/${daily.id}`],
  ] as const)
    expect((await api(method, path, body)).status, `${method} ${path}`).toBe(403);
});

test("what such a session types claims nothing, and still keeps others out", async () => {
  const { s, task, far, peer, api, run } = await setup();
  const { flows, agents, roles, levels } = s;
  const context = sessionContext({ agents, roles, flows, levels });
  flows.create("shared");
  expect((await run(task.id, "shared")).status).toBe(202);
  context.prompt(peer, "/shared now");
  expect(flows.uses.of(far.id)).not.toContain("shared");
  expect(flows.follows.of(far.id)).toContain("shared");
  // Not even once the space elsewhere is done with it.
  flows.uses.remove(task.id, "shared");
  expect((await api("GET", "/flows/shared")).status).toBe(403);
});

test("a schedule left of a deleted workflow gives it no claim on the next of that name", async () => {
  const { s, far, api } = await setup();
  const { id } = (await api("POST", "/flows", { name: "deploy" })).body as Flow;
  const action = { kind: "workflow", workflow: id };
  const at = { name: "deploy", spaceId: far.id, schedule: NEVER, action, showInWhatsNew: false };
  expect((await api("POST", "/tasks", at)).status).toBe(201);
  s.flows.delete(id, s.flows.get(id).version);
  const res = await s.call("/flows", { method: "POST", body: { name: "deploy" } });
  expect(((await res.json()) as Flow).id).toBe("deploy-2");
});
