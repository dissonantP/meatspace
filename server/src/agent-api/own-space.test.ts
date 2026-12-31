import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_SPACE_ID, type MachineLevel, Space, type Task } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { fakeAgentCommand } from "../agents/testing/fake";
import { makeServer, stopServers, tmp, until } from "../chain/testing/server";

// Task 507: whatever its machine's level, an agent administers its own space, and those below it on its machine,
// through the API, and nothing else.
// "box" is the fake agent.

vi.setConfig({ testTimeout: 90_000 });
afterEach(stopServers);

const BELOW_FULL: MachineLevel[] = ["isolated", "replies-only", "chat-only"];
const daily = "0 9 * * *";

/** Team and its subspace Task here, and Money under Team on "box" at `level`, each with an agent. */
async function setup(level: MachineLevel) {
  const s = makeServer();
  const { top, task, lead, worker } = await s.spaceTeam();
  const root = tmp();
  const command = fakeAgentCommand(tmp());
  const host = { command: [command.command, ...command.args], prefix: ["env"], roots: [root] };
  expect((await s.call("/hosts/box", { method: "PUT", body: host })).status).toBe(200);
  expect((await s.call("/hosts/box/level", { method: "PUT", body: { level } })).status).toBe(200);
  const settings = { host: "box", folder: { kind: "existing", path: root }, permissionMode: "auto" };
  const made = await s.call("/spaces", { method: "POST", body: { name: "Money", parentId: top.id, settings } });
  const far = Space.parse(await made.json());
  const peer = await s.startSpace(far);
  /** The API as the agent on "box", straight from its token. */
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await s.app.request(`/api${path}`, {
      method,
      headers: { authorization: `Bearer ${s.agentTokens.of(peer)}`, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text && res.headers.get("content-type")?.includes("json") && JSON.parse(text) };
  };
  const schedule = (over: object = {}) => ({
    name: "check",
    spaceId: far.id,
    schedule: daily,
    action: { kind: "prompt", text: "look at the money" },
    ...over,
  });
  return { s, top, task, lead, worker, far, peer, api, schedule, root };
}

test.each(BELOW_FULL)("%s: it makes, runs and deletes its schedules, flags itself and reads usage", async (level) => {
  const { s, far, peer, api, schedule } = await setup(level);
  const tool = (method: string, path: string, body?: unknown) =>
    s.result(peer, "app_api", { method, path: `/api${path}`, ...(body !== undefined && { body }) });

  // The three calls a space's own scheduled prompts make, through the MCP tool.
  expect((await tool("GET", "/usage")).status).toBe(200);
  expect((await tool("PATCH", `/spaces/${far.id}`, { settings: { needsYou: true } })).status).toBe(200);
  // Its own: only its reply marks it.
  expect(s.spaces.get(far.id).settings.needsYou).toBeFalsy();
  const made = await tool("POST", "/tasks", schedule());
  expect(made.status).toBe(201);
  const { id } = made.body as Task;

  // Its prompt reaches it, marked as written on that machine.
  expect((await api("POST", `/tasks/${id}/run`)).status).toBe(202);
  const prompted = await until(() => {
    const said = s.agents.lastMessage(peer) ?? "";
    return said.includes("A scheduled task") && said;
  }, "the schedule's prompt");
  expect(prompted).toContain("an agent on box set up");
  expect(prompted).not.toContain("the user set up");
  expect((await tool("DELETE", `/tasks/${id}`)).status).toBe(204);
  expect(s.tasks.list()).toEqual([]);

  const listed = (await tool("GET", "/routes?compact=true")).body as string[];
  expect(listed).toContain("DELETE /api/tasks/:id");
  expect(listed).not.toContain("GET /api/spaces");
  expect(listed).not.toContain("GET /api/spaces/whats-new");
});

test.each(BELOW_FULL)("%s: nothing beyond its own space and those below it on its machine", async (level) => {
  const { s, top, task, worker, far, api, schedule } = await setup(level);
  const theirs = s.tasks.create({ ...schedule({ spaceId: task.id }), schedule: daily } as never);
  const out = s.tasks.create(schedule({ output: { spaceId: task.id } }) as never);
  const closed: [string, string, unknown?][] = [
    ["GET", "/spaces"],
    ["GET", "/spaces/whats-new"],
    ["GET", `/spaces/${task.id}`],
    ["PATCH", `/spaces/${task.id}`, { settings: { needsYou: true } }],
    ["POST", "/spaces", { name: "X", parentId: task.id }],
    ["DELETE", `/spaces/${far.id}`],
    ["POST", `/spaces/${far.id}/move`, { parentId: task.id }],
    ["GET", `/spaces/${far.id}/machine-move?host=local`],
    ["PATCH", `/spaces/${far.id}`, { settings: { host: "local", folder: { kind: "auto" } } }],
    ["PATCH", `/spaces/${far.id}`, { settings: { permissionMode: "bypassPermissions" } }],
    ["PATCH", `/spaces/${far.id}`, { settings: { preamble: "do this" } }],
    ["PATCH", `/spaces/${far.id}`, { settings: { role: "not-a-role" } }],
    ["PATCH", `/spaces/${far.id}`, { settings: { agentCli: "tell the others" } }],
    ["GET", `/spaces/${far.id}/summary`],
    ["GET", `/spaces/${far.id}/agent/briefing`],
    ["POST", `/spaces/${far.id}/agent/prompt`, { text: "as the user" }],
    ["PUT", `/spaces/${far.id}/agent/mode`, { modeId: "bypassPermissions" }],
    ["GET", `/spaces/${task.id}/docs`],
    ["GET", `/spaces/${far.id}/linked-from/a.md`],
    ["POST", "/tasks", schedule({ spaceId: task.id })],
    ["POST", "/tasks", schedule({ output: { spaceId: task.id } })],
    ["GET", `/tasks/${theirs.id}`],
    ["PUT", `/tasks/${theirs.id}`, schedule()],
    ["DELETE", `/tasks/${theirs.id}`],
    ["POST", `/tasks/${theirs.id}/run`],
    ["POST", `/tasks/${out.id}/run`],
    ["PUT", `/tasks/${out.id}`, schedule({ output: { spaceId: task.id } })],
    ["POST", "/tasks", schedule({ action: { kind: "workflow", workflow: "not-its-own" } })],
    ["POST", `/spaces/${far.id}/workflows/not-its-own/run`],
    ["GET", "/agents/sessions"],
    ["POST", `/agents/sessions/${worker}/prompt`, { text: "hi" }],
    ["GET", "/hosts"],
    ["PUT", "/hosts/box/level", { level: "full" }],
    ["GET", "/terminals"],
    ["POST", "/terminals", { spaceId: far.id }],
    ["GET", "/activity"],
    ["GET", "/requests"],
    ["GET", "/roles/builder"],
    // Its own workflows only, on a Chat only machine (flows/machines.test.ts).
    ["GET", "/flows/not-its-own/prompt/more"],
    ...(level === "chat-only" ? [] : [["GET", "/flows"] as [string, string]]),
    ["GET", "/notifications"],
    ["PATCH", "/notifications", { sendMode: "all" }],
    ["GET", "/subscriptions"],
  ];
  for (const [method, path, body] of closed)
    expect((await api(method, path, body)).status, `${method} ${path}`).toBe(403);
  expect(((await api("GET", "/tasks")).body as Task[]).map((t) => t.spaceId)).toEqual([far.id]);
  expect((await api("GET", `/tasks?space=${task.id}`)).body).toEqual([]);
  expect((await api("DELETE", `/tasks/${out.id}`)).status).toBe(204);
  expect(s.spaces.get(far.id).parentId).toBe(top.id);
});

test.each(BELOW_FULL)("%s: its docs, Site and settings are its own to change", async (level) => {
  const { s, far, api } = await setup(level);
  expect((await api("GET", `/spaces/${far.id}`)).status).toBe(200);
  const settings = { color: "red", model: null };
  expect((await api("PATCH", `/spaces/${far.id}`, { settings })).status).toBe(200);
  // What other agents read of a space: not where they aren't heard.
  const told = level === "chat-only" ? 200 : 403;
  expect((await api("PATCH", `/spaces/${far.id}`, { name: "Cash" })).status).toBe(told);
  expect((await api("PATCH", `/spaces/${far.id}`, { settings: { description: "money" } })).status).toBe(told);
  expect((await api("PATCH", `/spaces/${far.id}`, { settings: { tags: ["x"] } })).status).toBe(told);
  expect(s.spaces.get(far.id).name).toBe(level === "chat-only" ? "Cash" : "Money");
  const site = async (folder: string) => (await api("POST", `/spaces/${far.id}/site`, { folder })).status;
  if (level !== "chat-only") expect(await site("tell-the-others")).toBe(403);
  expect((await api("PUT", `/spaces/${far.id}/docs/notes.md`, { text: "x" })).status).not.toBe(403);
  expect((await api("POST", `/spaces/${far.id}/agent/restart`)).status).toBe(202);
});

test("its notifications say which machine they're from and open its own pages or an outside site, if the user lets it send", async () => {
  const { s, task, far, api } = await setup("isolated");
  const send = (url?: string) => api("POST", "/notifications/send", { title: "Money", body: "look", url });
  expect((await send()).status).toBe(403);
  const body = { sendMode: "all", notifier: "pushover", pushover: { appToken: "a", userKey: "u" } };
  expect((await s.call("/notifications", { method: "PATCH", body })).status).toBe(200);
  expect((await send()).status).toBe(204);
  expect(s.alerts.at(-1)?.alert).toMatchObject({ title: "box: Money", url: `/s/${far.id}` });
  expect((await send("HTTPS://Ex\u0430mple.com:443/a/../paper?q=1#top")).status).toBe(204);
  expect(s.alerts.at(-1)?.alert).toMatchObject({
    title: "box: Money",
    // The host as the browser reads it, so the Cyrillic letter shows.
    body: "xn--exmple-4nf.com\nlook",
    url: "https://xn--exmple-4nf.com/paper?q=1#top",
  });
  const long = `trusted.example.${"a".repeat(60)}.other.example`;
  expect((await send(`https://${long}/`)).status).toBe(204);
  expect(s.alerts.at(-1)?.alert.body).toBe(`…${long.slice(-60)}\nlook`);
  // The App's own address, as the user saving the settings from it recorded it.
  const headers = { origin: "https://meatspace.example" };
  await s.call("/notifications", { method: "PATCH", body: {}, headers });
  const sent = s.alerts.length;
  for (const url of [
    `/s/${task.id}`,
    `/site/${far.id}/../${task.id}/`,
    "//example.com/",
    "http://example.com/",
    "javascript:alert(1)",
    "data:text/html,x",
    "blob:https://example.com/x",
    "file:///etc/passwd",
    "https://user@example.com/",
    "https://:secret@example.com/",
    "https://",
    "https://a b/",
    `https://example.com/${"a".repeat(500)}`,
    `https://meatspace.example/s/${task.id}`,
    "https://MEATSPACE.example.:8443/",
    "https:\\\\meatspace.example/admin",
  ])
    expect((await send(url)).status, url).toBe(403);
  expect(s.alerts.length).toBe(sent);
});

test("what an unheard machine's agent wrote into a schedule isn't given to other agents, until the user rewrites it", async () => {
  const { s, lead, peer, api, schedule } = await setup("isolated");
  const { id } = (await api("POST", "/tasks", schedule())).body as Task;
  const as = async (session: string) => {
    const headers = { authorization: `Bearer ${s.agentTokens.of(session)}` };
    return JSON.stringify(await (await s.app.request(`/api/tasks/${id}`, { headers })).json());
  };
  expect(await as(lead)).not.toContain("look at the money");
  expect(await as(peer)).toContain("look at the money");
  // A change of when, not of what, leaves it that machine's.
  await s.call(`/tasks/${id}`, { method: "PUT", body: schedule({ enabled: false }) });
  expect(s.tasks.get(id).fromHost).toMatch(/^box\//);
  await s.call(`/tasks/${id}`, {
    method: "PUT",
    body: schedule({ name: "mine", action: { kind: "prompt", text: "new" } }),
  });
  expect(s.tasks.get(id).fromHost).toBeUndefined();
});

test("a command of its space that was saved for Meatspace's machine can only be deleted", async () => {
  const { s, far, api, schedule, root } = await setup("chat-only");
  // Saved while the space was here, and naming a folder here, so it goes on running here.
  s.spaces.change(far.id, { settings: { host: "local" } });
  const action = { kind: "process" as const, command: "true", cwd: s.dirs.projects };
  const { id } = s.tasks.create(schedule({ action }) as never);
  s.spaces.change(far.id, { settings: { host: "box" } });
  const often = schedule({ action, schedule: "* * * * *" });
  expect((await api("PUT", `/tasks/${id}`, often)).status).toBe(403);
  expect((await api("POST", `/tasks/${id}/run`)).status).toBe(403);
  // A command of its own runs on its own machine.
  const own = await api("POST", "/tasks", schedule({ action: { kind: "process", command: "true", cwd: root } }));
  expect(own.body).toMatchObject({ machine: "box" });
  expect((await api("DELETE", `/tasks/${id}`)).status).toBe(204);
});

test("renaming its space or moving its docs rewrites links only in its own docs", async () => {
  const { s, task, far, api, root } = await setup("chat-only");
  const doc = async (space: string, name: string, text: string) =>
    expect((await s.call(`/spaces/${space}/docs/${name}`, { method: "PUT", body: { text } })).status).toBe(200);
  writeFileSync(join(root, "a.md"), "# A");
  await doc(task.id, "theirs", "[[Team/Money:a]]");
  expect((await api("POST", `/spaces/${far.id}/move-doc`, { from: "a", to: "b" })).status).toBe(204);
  expect((await api("PATCH", `/spaces/${far.id}`, { name: "Cash" })).status).toBe(200);
  const theirs = await s.call(`/spaces/${task.id}/docs/theirs`);
  expect(JSON.stringify(await theirs.json())).toContain("[[Team/Money:a]]");
});

test("what an unheard machine's agent named a schedule isn't on the board others read, nor saved over", async () => {
  const { s, lead, peer, api, schedule } = await setup("isolated");
  const once = "0 0 9 1 1 * 2099";
  const { id } = (await api("POST", "/tasks", schedule({ name: "pay me", schedule: once }))).body as Task;
  const as = async (path: string, init: RequestInit = {}) => {
    const headers = { authorization: `Bearer ${s.agentTokens.of(lead)}`, "content-type": "application/json" };
    return s.app.request(`/api${path}`, { ...init, headers });
  };
  expect(await (await as("/requests")).text()).not.toContain("pay me");
  // Its own runs it reads.
  expect((await api("POST", `/tasks/${id}/run`)).status).toBe(202);
  await until(() => s.agents.lastMessage(peer)?.includes("A scheduled task"), "the run");
  expect((await api("GET", `/activity/sessions/task-${id}`)).status).toBe(200);
  expect((await api("GET", `/activity/sessions/${lead}`)).status).toBe(403);
  const told = (await (await as(`/tasks/${id}`)).json()) as Task;
  // An agent here may change it once its space, and no agent from there, is here.
  await s.agents.end(peer);
  s.spaces.change(told.spaceId, { settings: { host: "local" } });
  expect((await as(`/tasks/${id}`, { method: "PUT", body: JSON.stringify(told) })).status).toBe(409);
  expect(s.tasks.get(id).name).toBe("pay me");
});

test("a workflow its space already uses can be run and scheduled", async () => {
  const { s, far, api, schedule } = await setup("chat-only");
  const flow = s.flows.create("count");
  const run = () => api("POST", `/spaces/${far.id}/workflows/${flow.id}/run`);
  const action = { kind: "workflow", workflow: flow.id };
  expect((await run()).status).toBe(403);
  s.flows.uses.add(far.id, flow.id);
  expect((await api("POST", "/tasks", schedule({ action }))).status).toBe(201);
  expect((await run()).status).toBe(202);
});

/** Money's subspace Bills, and Far under Bills, on "box", and Home, a subspace of Money on Meatspace's machine. */
async function children(level: MachineLevel) {
  const t = await setup(level);
  const { s, far, root } = t;
  const space = async (name: string, parentId: string, host = "box") => {
    // Under a folder its machine allows.
    const path = join(host === "box" ? root : s.dirs.projects, name.toLowerCase());
    mkdirSync(path, { recursive: true });
    const folder = { kind: "existing", path };
    const settings = { host, folder, permissionMode: "auto" };
    const made = await s.call("/spaces", { method: "POST", body: { name, parentId, settings } });
    const body = await made.json();
    expect(made.status, JSON.stringify(body)).toBe(201);
    return Space.parse(body);
  };
  const bills = await space("Bills", far.id);
  const deep = await space("Deep", bills.id);
  return { ...t, bills, deep, space };
}

test.each(BELOW_FULL)("%s: it administers the spaces below it on its machine, and deletes them", async (level) => {
  const { s, bills, deep, peer, api, schedule } = await children(level);
  const theirs = s.tasks.create(schedule({ spaceId: deep.id }) as never);
  expect((await api("GET", `/spaces/${deep.id}`)).status).toBe(200);
  expect((await api("PATCH", `/spaces/${bills.id}`, { settings: { needsYou: true } })).status).toBe(200);
  expect((await api("PUT", `/spaces/${bills.id}/docs/notes.md`, { text: "x" })).status).not.toBe(403);
  expect(((await api("GET", "/tasks")).body as Task[]).map((t) => t.id)).toContain(theirs.id);
  expect((await api("DELETE", `/tasks/${theirs.id}`)).status).toBe(204);
  expect((await s.result(peer, "delete_space", { spaceId: bills.id })).error).toBeUndefined();
  expect(s.spaces.has(bills.id) || s.spaces.has(deep.id)).toBe(false);
});

test.each(BELOW_FULL)("%s: what a child's agent is told is sent only from a machine that is heard", async (level) => {
  const { s, bills, api, schedule } = await children(level);
  const made = await api("POST", "/tasks", schedule({ spaceId: bills.id }));
  expect(made.status).toBe(level === "chat-only" ? 201 : 403);
  // Saved by the user, it isn't run for an unheard machine either.
  const { id } = s.tasks.create(schedule({ spaceId: bills.id }) as never);
  expect((await api("POST", `/tasks/${id}/run`)).status).toBe(level === "chat-only" ? 202 : 403);
  const settings = { permissionMode: "auto" };
  const create = await api("POST", "/spaces", { name: "New", parentId: bills.id, settings: { host: "box" } });
  expect(create.status).toBe(level === "chat-only" ? 201 : 403);
  expect((await api("POST", "/spaces", { name: "N", parentId: bills.id, settings })).status).toBe(403);
});

test("chat-only: it moves a child, and a message starts one that runs in its permission mode", async () => {
  const { s, far, bills, deep, peer, api } = await children("chat-only");
  expect((await api("POST", `/spaces/${deep.id}/move`, { parentId: far.id })).status).toBe(200);
  expect(s.spaces.get(deep.id).parentId).toBe(far.id);
  s.spaces.change(deep.id, { settings: { permissionMode: "bypassPermissions" } });
  const refused = await s.tool(peer, "message_agent", { spaceId: deep.id, text: "hi" });
  expect(refused.result.content[0].text).toContain("has no agent");
  // Its own mode, which a child has to be set to for it to start one there.
  s.spaces.change(bills.id, { settings: { permissionMode: s.agents.get(peer)?.modes?.currentModeId ?? "default" } });
  expect((await s.result(peer, "message_agent", { spaceId: bills.id, text: "hi" })).error).toBeUndefined();
  await until(() => s.agents.ofSpace(bills.id), "the child's agent");
  expect(s.agents.ofSpace(bills.id)?.host).toBe("box");
});

test.each(BELOW_FULL)("%s: a space below on another machine, and what holds one, stay the user's", async (level) => {
  const { s, bills, deep, top, far, peer, api, space } = await children(level);
  const home = await space("Home", deep.id, "local");
  for (const [method, path, body] of [
    ["GET", `/spaces/${home.id}`],
    ["DELETE", `/spaces/${home.id}`],
    ["DELETE", `/spaces/${bills.id}`],
    ["GET", `/spaces/${bills.id}/deletion`],
    ["POST", `/spaces/${bills.id}/move`, { parentId: far.id }],
    ["DELETE", `/spaces/${top.id}`],
  ] as [string, string, unknown?][])
    expect((await api(method, path, body)).status, `${method} ${path}`).toBe(403);
  expect((await s.tool(peer, "delete_space", { spaceId: bills.id })).result.isError).toBe(true);
  expect(s.spaces.has(home.id)).toBe(true);
});

test("a child with a terminal open in it isn't deleted", async () => {
  const { s, bills, deep, api } = await children("chat-only");
  const opened = await s.call("/terminals", { method: "POST", body: { spaceId: deep.id } });
  expect(opened.status).toBe(201);
  expect((await api("DELETE", `/spaces/${bills.id}`)).status).toBe(403);
  expect(s.spaces.has(deep.id)).toBe(true);
});

test("chat-only: a user's schedule it moves to another space is told as its machine's", async () => {
  const { s, far, bills, api, schedule } = await children("chat-only");
  const { id } = s.tasks.create(schedule({ spaceId: bills.id }) as never);
  expect((await api("PUT", `/tasks/${id}`, schedule({ spaceId: far.id }))).status).toBe(200);
  expect(s.tasks.get(id).fromHost).toMatch(/^box\//);
});

test.each(BELOW_FULL)("%s: sleep, wake and cancel reach only below it", async (level) => {
  const { s, top, task, peer } = await children(level);
  for (const tool of ["sleep_agent", "wake_agent", "cancel_turn"])
    for (const { id } of [top, task])
      expect((await s.tool(peer, tool, { spaceId: id })).result.isError, tool).toBe(true);
});

test("`files` doesn't take a folder that a space outside uses", async () => {
  const { s, bills, task, api, root } = await children("chat-only");
  const path = join(root, "bills", "shared");
  mkdirSync(path);
  s.spaces.change(bills.id, { settings: { folder: { kind: "new-repo", path: join(root, "bills") } } });
  s.spaces.change(task.id, { settings: { host: "box", folder: { kind: "existing", path } } });
  expect((await api("DELETE", `/spaces/${bills.id}?files=true`)).status).toBe(403);
  expect(s.spaces.has(bills.id)).toBe(true);
});

test.each(BELOW_FULL)("%s: it restarts its conversation, cancels and manages its queue", async (level) => {
  const { s, far, api, peer } = await setup(level);
  expect((await s.call(`/spaces/${far.id}/agent/prompt`, { method: "POST", body: { text: "wait" } })).status).toBe(202);
  await until(() => s.agents.get(peer)?.state === "running", "a turn");
  await s.call(`/spaces/${far.id}/agent/prompt`, { method: "POST", body: { text: "first" } });
  const queue = async () => (await api("GET", `/spaces/${far.id}/agent/queue`)).body as { id: string; text: string }[];
  const [first] = await queue();
  expect(first?.text).toBe("first");
  expect((await api("DELETE", `/spaces/${far.id}/agent/queue/${first?.id}`)).status).toBe(204);
  expect(await queue()).toEqual([]);
  expect((await api("POST", `/spaces/${far.id}/agent/cancel`)).status).toBe(204);
  await until(() => s.agents.get(peer)?.state === "idle", "the turn to stop");
  expect((await api("POST", `/spaces/${far.id}/agent/new-conversation`)).status).toBe(200);
  expect(s.spaceAgents.of(far.id)?.id).not.toBe(peer);
});

const newRole = (id: string, over: object = {}) => ({
  id,
  name: id,
  description: "writes",
  prompt: "the user's words",
  ...over,
});

test.each(BELOW_FULL)("%s: a role is picked, by name, only from a machine that is heard", async (level) => {
  const { s, far, api } = await setup(level);
  expect((await s.call("/roles", { method: "POST", body: newRole("scribe") })).status).toBe(201);
  const picked = (await api("PATCH", `/spaces/${far.id}`, { settings: { role: "scribe" } })).status;
  const listed = await api("GET", "/roles");
  expect([picked, listed.status]).toEqual(level === "chat-only" ? [200, 200] : [403, 403]);
  expect(JSON.stringify(listed.body)).not.toContain("the user's words");
});

test("nothing it picks lets its next agent do more unasked than the one it has", async () => {
  const { s, far, api, peer } = await setup("chat-only");
  for (const role of [
    newRole("loose", { permissionMode: "bypassPermissions" }),
    newRole("narrow", { tools: ["Read"] }),
  ])
    expect((await s.call("/roles", { method: "POST", body: role })).status).toBe(201);
  const pick = async (role: string | null) =>
    (
      await s.result(peer, "app_api", {
        method: "PATCH",
        path: `/api/spaces/${far.id}`,
        body: { settings: { role } },
      })
    ).status;
  // A role that limits tools is taken up, but not dropped.
  expect(await pick("narrow")).toBe(200);
  expect(await pick(null)).toBe(403);
  expect(await pick("loose")).toBe(403);
  // With no mode of its own, which would be the user's, a role's mode is the one it starts in.
  s.spaces.change(far.id, { settings: { role: undefined, permissionMode: undefined } });
  expect(await pick("loose")).toBe(403);
  s.spaces.change(far.id, { settings: { role: "loose" } });
  expect((await api("POST", `/spaces/${far.id}/agent/new-conversation`)).status).toBe(403);
});

test("an agent can't put a space at the root or take one from there, here or from another machine", async () => {
  const { s, lead, far, api } = await setup("isolated");
  const here = await s.createSpace("Here", HOME_SPACE_ID);
  const rooted = await s.createSpace("Aside", HOME_SPACE_ID);
  s.spaces.move(rooted.id, { parentId: null });
  const local = async (path: string, body: unknown) => {
    const headers = { authorization: `Bearer ${s.agentTokens.of(lead)}`, "content-type": "application/json" };
    return (await s.app.request(`/api${path}`, { method: "POST", headers, body: JSON.stringify(body) })).status;
  };
  expect(await local("/spaces", { name: "New", parentId: null })).toBe(403);
  expect(await local(`/spaces/${here.id}/move`, { parentId: null })).toBe(403);
  expect(await local(`/spaces/${rooted.id}/move`, { parentId: HOME_SPACE_ID })).toBe(403);
  expect((await api("POST", "/spaces", { name: "New", parentId: null })).status).toBe(403);
  expect((await api("POST", `/spaces/${far.id}/move`, { parentId: null })).status).toBe(403);
});
