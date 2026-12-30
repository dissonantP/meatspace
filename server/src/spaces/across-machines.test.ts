import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type AgentsAcross, HOME_SPACE_ID, type MachineLevel, Space } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { callerMode } from "../agents/modes";
import { fakeAgentCommand } from "../agents/testing/fake";
import { makeServer, stopServers, tmp, until } from "../chain/testing/server";

// Task 478: agents make agents on other machines, as far as the user's setting allows it. The hosts "box" and "mac" are
// fake agents with folders of their own. What agents elsewhere may do goes by their machine's level (task 481).

vi.setConfig({ testTimeout: 90_000 });
afterEach(stopServers);

const SETTING = "/settings/agents-across-machines";

/** Team and its subspace Task here, and Far under Team on "box", each with an agent. */
async function setup(level: MachineLevel = "chat-only") {
  const s = makeServer();
  const { top, task, lead, worker } = await s.spaceTeam();
  const roots = { box: tmp(), mac: tmp() };
  for (const [name, root] of Object.entries(roots)) {
    const command = fakeAgentCommand(tmp());
    const body = { command: [command.command, ...command.args], prefix: ["env"], roots: [root] };
    expect((await s.call(`/hosts/${name}`, { method: "PUT", body })).status).toBe(200);
    expect((await s.call(`/hosts/${name}/level`, { method: "PUT", body: { level } })).status).toBe(200);
  }
  const make = async (name: string, parentId: string, settings: object) => {
    const res = await s.call("/spaces", { method: "POST", body: { name, parentId, settings } });
    expect(res.status, await res.clone().text()).toBe(201);
    return Space.parse(await res.json());
  };
  const onBox = { host: "box", folder: { kind: "existing", path: roots.box } };
  const far = await make("Far", top.id, { ...onBox, permissionMode: "auto" });
  const peer = await s.startSpace(far);
  const refused = async (id: string, name: string, args: unknown = {}) => {
    const { result, error } = await s.tool(id, name, args);
    expect(!!error || result.isError, `${name} is refused`).toBe(true);
    return (result?.content[0].text ?? error.message) as string;
  };
  /** The API as session `id`, straight from its token: what a peer could do without its tools. */
  const api = (id: string, method: string, path: string, body?: unknown) =>
    s.app.request(`/api${path}`, {
      method,
      headers: { authorization: `Bearer ${s.agentTokens.of(id)}`, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const set = async (from: AgentsAcross) =>
    expect((await s.call(SETTING, { method: "PUT", body: { from } })).status).toBe(200);
  return { s, top, task, lead, worker, far, peer, roots, onBox, make, refused, api, set };
}

test("at first only agents on Meatspace's machine may on others, and only the user changes it", async () => {
  const { s, lead, peer, api } = await setup();
  expect(await (await s.call(SETTING)).json()).toEqual({ from: "from-here" });
  for (const id of [lead, peer]) expect((await api(id, "PUT", SETTING, { from: "off" })).status).toBe(403);
  expect(await (await s.call(SETTING)).json()).toEqual({ from: "from-here" });
});

test("an agent here makes spaces on another machine, starts their agents and closes them again", async () => {
  const { s, lead, top, roots, onBox } = await setup("full");
  const { hosts, note } = await s.result(lead, "list_hosts");
  expect(note).toBeUndefined();
  expect(hosts).toContainEqual({ host: "box", folders: [roots.box], connected: expect.any(Boolean) });
  expect(hosts).toContainEqual(expect.objectContaining({ host: "local", yours: true, runsMeatspace: true }));

  const made = await s.result(lead, "create_space", { name: "Probe", preamble: "context", ...onBox });
  expect(s.spaces.get(made.spaceId)).toMatchObject({
    parentId: top.id,
    createdBy: top.id,
    settings: { host: "box", permissionMode: "auto" },
  });
  await s.result(lead, "message_agent", { spaceId: made.spaceId, text: "look around" });
  const agent = await until(() => s.spaceAgents.of(made.spaceId), "its agent");
  expect(agent.host).toBe("box");
  await until(() => s.agents.lastMessage(agent.id)?.includes("look around"), "its first message");

  const worker = await s.result(lead, "start_worker", { name: "Helper", brief: "help out", ...onBox });
  expect(s.agents.get(worker.sessionId)?.host).toBe("box");
  expect(s.chain.managerOf(worker.sessionId)).toBe(lead);

  // Made from there in turn: closed along with it.
  await s.idle(agent.id);
  const below = await s.result(agent.id, "create_space", { name: "Deeper" });
  expect(await s.result(lead, "delete_space", { spaceId: made.spaceId })).toMatchObject({ deleted: 2 });
  expect(s.spaces.has(below.spaceId)).toBe(false);
  await s.result(lead, "delete_space", { spaceId: worker.spaceId });
  expect(s.spaces.has(worker.spaceId)).toBe(false);
});

test("an agent here leaves alone what it didn't make on another machine", async () => {
  const { s, lead, worker, top, far, onBox, make, refused, api } = await setup();
  const bare = await make("Bare", top.id, { ...onBox, permissionMode: "auto" });
  expect(await refused(lead, "message_agent", { spaceId: bare.id, text: "go" })).toContain("only the user");
  expect(s.spaceAgents.of(bare.id)).toBeUndefined();
  for (const id of [far.id, bare.id])
    expect(await refused(lead, "delete_space", { spaceId: id })).toContain("only the user");

  // Not outside its own branch, not in another mode, not with what isn't listed, and no files.
  expect((await api(worker, "POST", "/spaces", { name: "X", parentId: top.id, settings: onBox })).status).toBe(403);
  for (const extra of [{ permissionMode: "bypassPermissions" }, { model: "opus" }, { siteFolder: "site" }]) {
    const body = { name: "X", parentId: top.id, settings: { ...onBox, ...extra } };
    expect((await api(lead, "POST", "/spaces", body)).status, JSON.stringify(extra)).toBe(403);
  }
  const { spaceId } = await s.result(lead, "create_space", { name: "Mine", ...onBox });
  expect(await refused(lead, "delete_space", { spaceId, files: true })).toContain("files");
  expect((await s.call("/terminals", { method: "POST", body: { spaceId } })).status).toBe(201);
  expect(await refused(lead, "delete_space", { spaceId })).toContain("terminal");

  // Everything else there stays refused, also in what it made.
  for (const name of ["sleep_agent", "wake_agent", "cancel_turn"])
    expect(await refused(lead, name, { spaceId })).toContain("another machine");
  for (const [method, path, body] of [
    ["POST", "/terminals", { spaceId }],
    ["GET", `/spaces/${spaceId}/files`],
    ["PUT", `/spaces/${spaceId}/docs/a`, { text: "x" }],
    ["PATCH", `/spaces/${spaceId}`, { settings: { preamble: "x" } }],
    ["POST", `/spaces/${spaceId}/agent/prompt`, { text: "x" }],
    ["POST", `/spaces/${spaceId}/move`, { parentId: HOME_SPACE_ID }],
  ] as const)
    expect((await api(lead, method, path, body)).status, `${method} ${path}`).toBe(403);

  // The user changed its mode since: starting it is theirs.
  const again = await s.result(lead, "create_space", { name: "Again", ...onBox });
  s.spaces.change(again.spaceId, { settings: { permissionMode: "bypassPermissions" } });
  expect(await refused(lead, "message_agent", { spaceId: again.spaceId, text: "go" })).toContain("only the user");
});

test("an agent on a machine with full access makes them there, on Meatspace's and on a third", async () => {
  const { s, peer, far, roots, api, refused, set } = await setup("full");
  const { hosts } = await s.result(peer, "list_hosts");
  expect(hosts.map((h: { host: string }) => h.host).sort()).toEqual(["box", "local", "mac"]);
  const here = join(s.dirs.projects, "work");
  mkdirSync(here);
  for (const [host, path] of [
    ["local", here],
    ["mac", roots.mac],
    ["box", roots.box],
  ]) {
    const folder = { kind: "existing", path };
    const { spaceId } = await s.result(peer, "create_space", { name: `On ${host}`, host, folder });
    expect(s.spaces.get(spaceId)).toMatchObject({ parentId: far.id, createdBy: far.id });
    await s.result(peer, "message_agent", { spaceId, text: "please do X" });
    const agent = await until(() => s.spaceAgents.of(spaceId), "its agent");
    expect(agent.host ?? "local").toBe(host);
    await until(() => s.agents.lastMessage(agent.id)?.includes("please do X"), "its first message");
    await s.result(peer, "delete_space", { spaceId });
    expect(s.spaces.has(spaceId)).toBe(false);
  }

  // The third is under the user's setting, as it is for an agent here; Meatspace's machine and its own aren't.
  await set("off");
  expect(await refused(peer, "create_space", { name: "X", host: "mac" })).toContain("Admin › Ephemeral environments");
  expect((await api(peer, "POST", "/spaces", { name: "X", parentId: far.id, settings: { host: "mac" } })).status).toBe(
    403,
  );
  await s.result(peer, "create_space", { name: "Here", host: "local" });
});

test("without full access an agent on another machine makes and deletes spaces only below its own, on its machine", async () => {
  const { s, peer, far, top, onBox, make, refused, api } = await setup();
  const bare = await make("Bare", far.id, { ...onBox, permissionMode: "bypassPermissions" });
  // Task 507: its own subtree on its own machine (see agent-api/own-space.ts).
  for (const [host, parentId] of [
    ["local", far.id],
    ["mac", far.id],
    ["box", top.id],
  ])
    expect((await api(peer, "POST", "/spaces", { name: "X", parentId, settings: { host } })).status).toBe(403);
  for (const { id } of [far, top]) expect((await api(peer, "DELETE", `/spaces/${id}`)).status).toBe(403);
  for (const name of ["start_worker", "list_hosts"])
    await refused(peer, name, { name: "X", brief: "b", spaceId: bare.id });
  expect(await refused(peer, "message_agent", { spaceId: bare.id, text: "go" })).toContain("only the user");
  expect(s.spaceAgents.of(bare.id)).toBeUndefined();
  expect((await api(peer, "DELETE", `/spaces/${bare.id}`)).status).toBe(204);
});

test("list_spaces says where a space is", async () => {
  const { s, lead, far } = await setup();
  type Node = { spaceId: string; host?: string; children: Node[] };
  const all = (n: Node): Node[] => [n, ...n.children.flatMap(all)];
  const nodes = all(await s.result(lead, "list_spaces"));
  expect(nodes.filter((n) => n.host).map((n) => [n.spaceId, n.host])).toEqual([[far.id, "box"]]);
});

test("turned off, it's refused at once, also for what was made before", async () => {
  const { s, lead, onBox, refused, set } = await setup();
  const { spaceId } = await s.result(lead, "create_space", { name: "Before", ...onBox });
  await set("off");
  const { hosts, note } = await s.result(lead, "list_hosts");
  expect(hosts.map((h: { yours?: boolean }) => h.yours)).toEqual([true]);
  expect(note).toContain("Admin › Ephemeral environments");
  for (const [name, args] of [
    ["create_space", { name: "X", host: "box" }],
    ["start_worker", { name: "X", brief: "b", ...onBox }],
    ["message_agent", { spaceId, text: "go" }],
    ["delete_space", { spaceId }],
  ] as const)
    expect(await refused(lead, name, args), name).toContain("Admin › Ephemeral environments");
  expect(s.spaceAgents.of(spaceId)).toBeUndefined();
  // Here it goes on as before.
  await s.result(lead, "create_space", { name: "Near" });
  await set("from-here");
  await s.result(lead, "delete_space", { spaceId });
});

test("what an agent on another machine says its mode is counts only if it's stricter than its space's", () => {
  const spaces = (permissionMode?: string) => ({ has: () => true, get: () => ({ settings: { permissionMode } }) });
  const says = (currentModeId?: string, host = "box") => ({ host, spaceId: "a", modes: { currentModeId } }) as never;
  expect(callerMode(says("bypassPermissions"), spaces("auto"))).toBe("auto");
  expect(callerMode(says("made-up"), spaces("auto"))).toBe("auto");
  expect(callerMode(says("plan"), spaces("auto"))).toBe("plan");
  expect(callerMode(says("bypassPermissions"), spaces())).toBe("default");
  expect(callerMode(says("bypassPermissions", "local"), spaces("auto"))).toBe("bypassPermissions");
});
