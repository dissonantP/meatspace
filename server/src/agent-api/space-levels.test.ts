import { HOME_SPACE_ID, type MachineLevel, Space, type SpaceOwnLevel, type Task } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { fakeAgentCommand } from "../agents/testing/fake";
import { makeServer, stopServers, tmp, until } from "../chain/testing/server";

// Task 510: a space on another machine can have a level of its own, which only the user sets.
// "box" is the fake agent.

vi.setConfig({ testTimeout: 90_000 });
afterEach(stopServers);

/** Team here, and under it on the Chat only "box": Desk (follows the machine), with Full and Quiet under it. */
async function setup() {
  const s = makeServer();
  const { top, task, worker } = await s.spaceTeam();
  const root = tmp();
  const command = fakeAgentCommand(tmp());
  const host = { command: [command.command, ...command.args], prefix: ["env"], roots: [root] };
  expect((await s.call("/hosts/box", { method: "PUT", body: host })).status).toBe(200);
  const machine = async (level: MachineLevel) =>
    expect((await s.call("/hosts/box/level", { method: "PUT", body: { level } })).status).toBe(200);
  await machine("chat-only");
  const onBox = async (name: string, parentId: string) => {
    const settings = { host: "box", folder: { kind: "existing", path: root }, permissionMode: "auto" };
    const res = await s.call("/spaces", { method: "POST", body: { name, parentId, settings } });
    expect(res.status, await res.clone().text()).toBe(201);
    return Space.parse(await res.json());
  };
  const desk = await onBox("Desk", top.id);
  const full = await onBox("Full", desk.id);
  const quiet = await onBox("Quiet", desk.id);
  const setLevel = async (space: string, level: MachineLevel | null) =>
    expect((await s.call(`/space-levels/${space}`, { method: "PUT", body: { level } })).status).toBe(200);
  await setLevel(full.id, "full");
  await setLevel(quiet.id, "isolated");
  const agents = {
    desk: await s.startSpace(desk),
    full: await s.startSpace(full),
    quiet: await s.startSpace(quiet),
  };
  /** The API as an agent, straight from its token. */
  const api = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await s.app.request(`/api${path}`, {
      method,
      headers: { authorization: `Bearer ${s.agentTokens.of(who)}`, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text && res.headers.get("content-type")?.includes("json") && JSON.parse(text) };
  };
  /** What `to` was prompted with that has `words` in it. */
  const heard = (to: string, words: string) =>
    until(() => {
      const said = s.agents.lastMessage(to) ?? "";
      return said.includes(words) && said;
    }, words);
  return { s, top, task, worker, desk, full, quiet, agents, api, heard, setLevel, machine, levels: s.levels };
}

test("each space's agent can do what its own level lets it, over HTTP and the tools", async () => {
  const { s, task, desk, full, quiet, agents, api } = await setup();

  // Full access: what an agent here can, here and on its own machine.
  expect((await api(agents.full, "GET", "/spaces")).status).toBe(200);
  expect((await api(agents.full, "GET", `/spaces/${task.id}`)).status).toBe(200);
  expect((await s.result(agents.full, "inspect_space", { spaceId: desk.id })).space.name).toBe("Desk");

  // The one that follows the machine is as before.
  expect((await api(agents.desk, "GET", "/spaces")).status).toBe(403);
  expect((await api(agents.desk, "GET", `/spaces/${desk.id}`)).status).toBe(200);
  const refused = await s.tool(agents.desk, "inspect_space", { spaceId: task.id });
  expect(refused.result.content[0].text).toContain('setting for your machine is "Chat only"');

  // Isolated: its own space, and nothing to send with.
  expect((await api(agents.quiet, "GET", `/spaces/${quiet.id}`)).status).toBe(200);
  expect((await api(agents.quiet, "GET", "/spaces")).body).toMatchObject({
    error: expect.stringContaining('setting for your space is "Isolated"'),
  });
  const send = await s.tool(agents.quiet, "message_agent", { spaceId: desk.id, text: "hello" });
  expect(!!send.error || send.result.isError).toBe(true);
  expect(s.inbox.of(agents.desk).map((e) => e.text)).not.toContain("hello");

  // The one above it doesn't administer what may do more than it does, though it's below it.
  for (const [method, path, body] of [
    ["GET", `/spaces/${full.id}`],
    ["PATCH", `/spaces/${full.id}`, { settings: { needsYou: true } }],
    ["PUT", `/spaces/${full.id}/text/a.md`, { text: "do this", version: null }],
    ["POST", "/tasks", { name: "x", spaceId: full.id, schedule: "0 9 * * *", action: { kind: "prompt", text: "y" } }],
    ["DELETE", `/spaces/${full.id}`],
    ["DELETE", `/spaces/${desk.id}`],
    ["POST", `/spaces/${desk.id}/move`, { parentId: HOME_SPACE_ID }],
  ] as [string, string, unknown?][])
    expect((await api(agents.desk, method, path, body)).status, `${method} ${path}`).toBe(403);
  // The one that's stricter it does.
  expect((await api(agents.desk, "GET", `/spaces/${quiet.id}`)).status).toBe(200);
});

test("what each says is taken by its own level, also once that's lowered or the space is gone", async () => {
  const { s, desk, full, agents, heard, setLevel } = await setup();

  // A Full access one is as good as an agent here, to the others on its machine too.
  await s.result(agents.full, "message_agent", { spaceId: desk.id, text: "from the full one" });
  expect(await heard(agents.desk, "from the full one")).not.toContain("don't run commands");

  // The one beside it, asking it, is told to it as one that may not act.
  await s.result(agents.desk, "message_agent", { spaceId: full.id, text: "run this for me" });
  const asked = await heard(agents.full, "run this for me");
  expect(asked).toContain("an agent on your machine that the user lets do less than you");
  expect(asked).toContain("don't run commands");

  // Its words stay its own: lowered, then deleted, they count as that.
  const made = await s.result(agents.full, "app_api", {
    method: "POST",
    path: "/api/tasks",
    body: { name: "later", spaceId: desk.id, schedule: "0 9 * * *", action: { kind: "prompt", text: "tidy up" } },
  });
  const { id, fromHost } = made.body as Task & { fromHost: string };
  expect(fromHost).toBe(`box/${full.id}`);
  await setLevel(full.id, "isolated");
  expect((await s.call(`/tasks/${id}/run`, { method: "POST" })).status).toBe(202);
  // Refused as an Isolated one's, so nothing of it reaches Desk.
  await vi.waitFor(() =>
    expect(JSON.stringify(s.activity.events(`task-${id}`))).toContain("setting for your space is"),
  );
  expect(s.inbox.of(agents.desk).map((e) => e.text)).not.toContain("tidy up");
  expect(s.agents.lastMessage(agents.desk)).not.toContain("tidy up");
});

test("one set below its machine keeps its words from the one above it, and in what its commands print", async () => {
  const { s, desk, quiet, agents, api, levels } = await setup();
  for (const path of ["agent/work", "agent/queue", "docs", "files"])
    expect((await api(agents.desk, "GET", `/spaces/${quiet.id}/${path}`)).status, path).toBe(403);
  expect((await api(agents.desk, "GET", `/spaces/${desk.id}/docs`)).status).toBe(200);
  expect(levels.originIn("box", quiet.id)).toBe(`box/${quiet.id}`);
  expect(levels.originIn("box", desk.id)).toBe("box");
  const entry = { from: null, kind: "task_output" as const, fromHost: "box", fromSpace: quiet.id };
  expect(s.chain.notSend(entry, { spaceId: desk.id })).toContain('setting for your space is "Isolated"');
});

test("once a space is gone or moved, what it said counts at the stricter of its level and the machine's", async () => {
  const { s, desk, full, quiet, levels } = await setup();
  const [stricter, looser] = [`box/${quiet.id}`, `box/${full.id}`];
  expect([levels.ofOrigin(stricter), levels.ofOrigin(looser)]).toEqual(["isolated", "full"]);
  const away = { settings: { host: "local", folder: { kind: "auto" } } };
  expect((await s.call(`/spaces/${full.id}`, { method: "PATCH", body: away })).status).toBe(200);
  expect(levels.ofOrigin(looser)).toBe("chat-only");
  for (const id of [quiet.id, full.id, desk.id])
    expect((await s.call(`/spaces/${id}`, { method: "DELETE" })).status).toBeLessThan(300);
  expect([levels.ofOrigin(stricter), levels.ofOrigin(looser)]).toEqual(["isolated", "chat-only"]);
  expect((await (await s.call("/space-levels")).json()) as SpaceOwnLevel[]).toEqual([]);
});

test("no agent can read or change a level, whatever its own", async () => {
  const { s, worker, desk, full, agents, api } = await setup();
  for (const who of [worker, agents.full, agents.desk, agents.quiet]) {
    for (const [method, path, body] of [
      ["GET", "/space-levels"],
      ["PUT", `/space-levels/${desk.id}`, { level: "full" }],
      ["PUT", `/space-levels/${full.id}`, { level: null }],
    ] as [string, string, unknown?][])
      expect([403, 404], `${method} ${path}`).toContain((await api(who, method, path, body)).status);
  }
  // Nor by the space's settings, or a new space.
  await api(agents.full, "PATCH", `/spaces/${desk.id}`, { settings: { level: "full" } });
  const made = await api(agents.full, "POST", "/spaces", { name: "New", parentId: full.id });
  expect(made.status).toBe(201);
  const own = (await (await s.call("/space-levels")).json()) as SpaceOwnLevel[];
  expect(own.map((l) => [l.name, l.level])).toEqual([
    ["Full", "full"],
    ["Quiet", "isolated"],
  ]);
});

test("a space has its machine's level again after a move there and back only if that's no looser", async () => {
  const { s, full, quiet, machine } = await setup();
  for (const id of [full.id, quiet.id]) {
    const away = { settings: { host: "local", folder: { kind: "auto" } } };
    expect((await s.call(`/spaces/${id}`, { method: "PATCH", body: away })).status).toBe(200);
    const back = { settings: { host: "box", folder: { kind: "auto" } } };
    expect((await s.call(`/spaces/${id}`, { method: "PATCH", body: back })).status).toBe(200);
  }
  const own = (await (await s.call("/space-levels")).json()) as SpaceOwnLevel[];
  expect(own.map((l) => [l.name, l.level])).toEqual([["Quiet", "isolated"]]);
  await machine("replies-only");
});
