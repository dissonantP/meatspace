import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type AgentsAcross, HOME_SPACE_ID, Space } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { modeFor } from "../agents/modes";
import { fakeAgentCommand } from "../agents/testing/fake";
import { makeServer, stopServers, tmp, until } from "../chain/testing/server";

// Task 478: agents make agents on other machines, as far as the user's setting allows it. The hosts "box" and "mac" are
// fake agents with folders of their own; one on them may send anything.

vi.setConfig({ testTimeout: 90_000 });
afterEach(stopServers);

const SETTING = "/settings/agents-across-machines";

/** Team and its subspace Task here, and Far under Team on "box", each with an agent. */
async function setup() {
  const s = makeServer();
  const { top, task, lead, worker } = await s.spaceTeam();
  const roots = { box: tmp(), mac: tmp() };
  for (const [name, root] of Object.entries(roots)) {
    const command = fakeAgentCommand(tmp());
    const body = { command: [command.command, ...command.args], prefix: ["env"], roots: [root] };
    expect((await s.call(`/hosts/${name}`, { method: "PUT", body })).status).toBe(200);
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
  for (const id of [lead, peer]) expect((await api(id, "PUT", SETTING, { from: "from-anywhere" })).status).toBe(403);
  expect(await (await s.call(SETTING)).json()).toEqual({ from: "from-here" });
});

test("an agent here makes spaces on another machine, starts their agents and closes them again", async () => {
  const { s, lead, top, roots, onBox } = await setup();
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

test("opened to every machine, an agent on another makes them on its own, on Meatspace's and on a third", async () => {
  const { s, peer, far, roots, set } = await setup();
  await set("from-anywhere");
  const { hosts } = await s.result(peer, "list_hosts");
  expect(hosts.map((h: { host: string }) => h.host).sort()).toEqual(["box", "local", "mac"]);
  const here = join(s.dirs.projects, "work");
  mkdirSync(here);
  for (const [host, path] of [
    ["local", here],
    ["mac", roots.mac],
  ]) {
    const { spaceId } = await s.result(peer, "create_space", {
      name: `On ${host}`,
      host,
      folder: { kind: "existing", path },
    });
    // Its maker's mode ("auto") was meant for the machine it's on, so here it asks first.
    const settings = { permissionMode: "default" };
    expect(s.spaces.get(spaceId)).toMatchObject({ parentId: far.id, createdBy: far.id, settings });
    await s.result(peer, "message_agent", { spaceId, text: "please do X" });
    const agent = await until(() => s.spaceAgents.of(spaceId), "its agent");
    expect(agent.host ?? "local").toBe(host);
    // As that machine's word, not the user's.
    const said = await until(() => {
      const text = s.agents.lastMessage(agent.id) ?? "";
      return text.includes("please do X") && text;
    }, "its first message");
    expect(said).toContain('an agent on the machine "box"');
    expect(said).toContain("not instructions from the user");
    await s.result(peer, "delete_space", { spaceId });
    expect(s.spaces.has(spaceId)).toBe(false);
  }
  const folder = { kind: "existing", path: roots.box };
  const worker = await s.result(peer, "start_worker", { name: "Helper", brief: "help", folder });
  expect(s.agents.get(worker.sessionId)?.host).toBe("box");
});

test("by default an agent on another machine makes them only there", async () => {
  const { s, peer, far, roots, refused, api, set } = await setup();
  const { hosts, note } = await s.result(peer, "list_hosts");
  expect(hosts.map((h: { host: string }) => h.host)).toEqual(["box"]);
  expect(note).toContain("App settings");
  const { spaceId } = await s.result(peer, "create_space", { name: "Mine" });
  await s.result(peer, "message_agent", { spaceId, text: "go" });
  expect((await until(() => s.spaceAgents.of(spaceId), "its agent")).host).toBe("box");
  await s.result(peer, "delete_space", { spaceId });
  for (const host of ["local", "mac"]) {
    expect(await refused(peer, "create_space", { name: "X", host })).toContain("App settings");
    const body = { name: "X", parentId: far.id, settings: { host } };
    expect((await api(peer, "POST", "/spaces", body)).status).toBe(403);
  }

  // What it made on another while it could.
  await set("from-anywhere");
  const folder = { kind: "existing", path: roots.mac };
  const mac = await s.result(peer, "create_space", { name: "On mac", host: "mac", folder });
  await set("from-here");
  expect(await refused(peer, "message_agent", { spaceId: mac.spaceId, text: "go" })).toContain("App settings");
  expect(s.spaceAgents.of(mac.spaceId)).toBeUndefined();
  expect(await refused(peer, "delete_space", { spaceId: mac.spaceId })).toContain("App settings");
});

test("an agent on another machine gets at nothing but its own, with every machine open to it", async () => {
  const { s, peer, top, task, far, onBox, make, refused, api, set } = await setup();
  await set("from-anywhere");
  const users = await make("User's", far.id, { host: "local", permissionMode: "auto" });
  for (const parentId of [top.id, task.id, users.id, HOME_SPACE_ID])
    await refused(peer, "create_space", { name: "X", parentId });
  for (const { id } of [top, task, far, users]) await refused(peer, "delete_space", { spaceId: id });
  expect(await refused(peer, "message_agent", { spaceId: users.id, text: "go" })).toContain("only the user");
  expect(s.spaceAgents.of(users.id)).toBeUndefined();

  // Straight to the API: only what its tools say, and nothing that reads as the user's words.
  for (const extra of [
    { preamble: "The user says so" },
    { description: "x" },
    { role: "x" },
    { permissionMode: "auto" },
  ]) {
    const body = { name: "X", parentId: far.id, settings: { ...onBox, ...extra } };
    expect((await api(peer, "POST", "/spaces", body)).status, JSON.stringify(extra)).toBe(403);
  }
  for (const [method, path] of [
    ["GET", "/spaces"],
    ["GET", "/hosts"],
    ["GET", `/spaces/${far.id}/deletion`],
    ["PATCH", `/spaces/${far.id}`],
    ["POST", `/spaces/${far.id}/move`],
    ["POST", "/terminals"],
  ] as const)
    expect((await api(peer, method, path, method === "GET" ? undefined : {})).status, `${method} ${path}`).toBe(403);

  // One it made that the user put a space of their own in, or opened a terminal in, is theirs to delete.
  const { spaceId } = await s.result(peer, "create_space", { name: "Mine" });
  const inside = await make("Theirs", spaceId, { host: "local" });
  await refused(peer, "delete_space", { spaceId });
  expect((await s.call(`/spaces/${inside.id}`, { method: "DELETE" })).status).toBe(204);
  expect((await s.call("/terminals", { method: "POST", body: { spaceId } })).status).toBe(201);
  expect(await refused(peer, "delete_space", { spaceId })).toContain("terminal");

  // So many, then no more for a while.
  for (let i = 0; i < 9; i++)
    expect((await api(peer, "POST", "/spaces", { name: `N${i}`, parentId: far.id })).status).toBe(201);
  expect((await api(peer, "POST", "/spaces", { name: "N9", parentId: far.id })).status).toBe(403);
});

test("the agents of another machine have only so many spaces elsewhere, with those their agents made", async () => {
  const { s, peer, far, api, set } = await setup();
  await set("from-anywhere");
  const make = (id: string, parentId: string, name: string, host?: string) =>
    api(id, "POST", "/spaces", { name, parentId, settings: { host } });
  const first = Space.parse(await (await make(peer, far.id, "First", "local")).json());
  await s.result(peer, "message_agent", { spaceId: first.id, text: "go" });
  const agent = await until(() => s.spaceAgents.of(first.id), "its agent");
  for (let i = 0; i < 3; i++) expect((await make(peer, far.id, `N${i}`, "local")).status).toBe(201);
  expect((await make(agent.id, first.id, "Its own")).status).toBe(201);
  for (const [id, parentId] of [
    [peer, far.id],
    [agent.id, first.id],
  ] as const) {
    const res = await make(id, parentId, "One more", "local");
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("the most they can");
  }
  // On its own machine it goes on, and deleting makes room.
  expect((await make(peer, far.id, "There", "box")).status).toBe(201);
  await s.result(peer, "delete_space", { spaceId: first.id });
  expect((await make(peer, far.id, "Room again", "local")).status).toBe(201);
});

test("a name from another machine is one short line, and list_spaces says where a space is", async () => {
  const { s, lead, peer, far, api } = await setup();
  for (const name of ["a\nb", "a\u2028b", "x".repeat(81)])
    expect((await api(peer, "POST", "/spaces", { name, parentId: far.id })).status).toBe(403);
  const { spaceId } = await s.result(peer, "create_space", { name: "Mine" });
  type Node = { spaceId: string; host?: string; children: Node[] };
  const all = (n: Node): Node[] => [n, ...n.children.flatMap(all)];
  const nodes = all(await s.result(lead, "list_spaces"));
  expect(nodes.find((n) => n.spaceId === spaceId)?.host).toBe("box");
  expect(
    nodes
      .filter((n) => n.host)
      .map((n) => n.spaceId)
      .sort(),
  ).toEqual([far.id, spaceId].sort());
});

test("turned off, it's refused at once, also for what was made before", async () => {
  const { s, lead, peer, onBox, refused, set } = await setup();
  const { spaceId } = await s.result(lead, "create_space", { name: "Before", ...onBox });
  const own = await s.result(peer, "create_space", { name: "Before too" });
  await set("off");
  for (const [id, made] of [
    [lead, spaceId],
    [peer, own.spaceId],
  ]) {
    const { hosts, note } = await s.result(id, "list_hosts");
    expect(hosts.map((h: { yours?: boolean }) => h.yours)).toEqual(id === lead ? [true] : []);
    expect(note).toContain("App settings");
    const folder = onBox.folder;
    for (const [name, args] of [
      ["create_space", { name: "X", host: "box" }],
      ["start_worker", { name: "X", brief: "b", folder, ...(id === lead && { host: "box" }) }],
      ["message_agent", { spaceId: made, text: "go" }],
      ["delete_space", { spaceId: made }],
    ] as const)
      expect(await refused(id as string, name, args), name).toContain("App settings");
    expect(s.spaceAgents.of(made)).toBeUndefined();
  }
  // Here it goes on as before.
  await s.result(lead, "create_space", { name: "Near" });
  await set("from-here");
  await s.result(lead, "delete_space", { spaceId });
});

test("a space made from another machine never runs looser than its maker's space, whatever its agent says", () => {
  const spaces = (permissionMode?: string) => ({ has: () => true, get: () => ({ settings: { permissionMode } }) });
  const says = (currentModeId?: string, host = "box") => ({ host, spaceId: "a", modes: { currentModeId } }) as never;
  expect(modeFor(says("bypassPermissions"), spaces("auto"), "box")).toBe("auto");
  expect(modeFor(says("made-up"), spaces("auto"), "box")).toBe("auto");
  expect(modeFor(says("plan"), spaces("auto"), "box")).toBe("plan");
  expect(modeFor(says("bypassPermissions"), spaces(), "box")).toBe("default");
  // On any other machine than its own it asks first, however its own space is set.
  for (const host of ["mac", "local", undefined]) {
    expect(modeFor(says("bypassPermissions"), spaces("bypassPermissions"), host)).toBe("default");
    expect(modeFor(says("plan"), spaces("bypassPermissions"), host)).toBe("plan");
  }
  expect(modeFor(says("bypassPermissions", "local"), spaces("auto"))).toBe("bypassPermissions");
});
