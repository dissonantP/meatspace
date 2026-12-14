import { HOME_SPACE_ID, type HostInfo, Space, type Task } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "../chain/testing/server";

afterEach(stopServers);

test("an agent finds the routes and uses them as the UI does, as itself", async () => {
  const s = makeServer();
  const { task, worker } = await s.spaceTeam();
  const api = (args: unknown) => s.result(worker, "app_api", args);

  const routes = (await api({ method: "GET", path: "/api/routes" })).body as {
    method: string;
    path: string;
    query?: { properties?: Record<string, unknown> };
    body?: { properties?: Record<string, unknown> };
  }[];
  const route = (method: string, path: string) => routes.find((r) => r.method === method && r.path === path);
  expect(Object.keys(route("POST", "/api/spaces")?.body?.properties ?? {})).toContain("name");
  expect(Object.keys(route("DELETE", "/api/spaces/:id")?.query?.properties ?? {})).toEqual(["files"]);
  expect(route("POST", "/api/tasks")?.body).toBeTruthy();
  // The user's own (login, logout, the password, first run) aren't listed.
  for (const path of ["/api/login", "/api/logout", "/api/account/password", "/api/setup/finish"])
    expect(route("POST", path)).toBeUndefined();

  const made = await api({ method: "POST", path: "/api/spaces", body: { name: "Made", parentId: task.id } });
  expect(made.status).toBe(201);
  const id = Space.parse(made.body).id;
  const renamed = await api({ method: "PATCH", path: `/api/spaces/${id}`, body: { name: "Renamed" } });
  expect(renamed.body.name).toBe("Renamed");
  expect((await api({ method: "PATCH", path: `/api/spaces/${id}`, body: { name: 3 } })).status).toBe(400);
  expect((await api({ method: "DELETE", path: `/api/spaces/${id}` })).status).toBe(204);
  expect((await s.call(`/spaces/${id}`)).status).toBe(404);

  // Versioned things take the version read.
  const role = await api({
    method: "POST",
    path: "/api/roles",
    body: { id: "helper", name: "Helper", description: "helps", prompt: "Help." },
  });
  expect(role.status).toBe(201);
  const change = {
    method: "PUT",
    path: "/api/roles/helper",
    body: { name: "Helper", description: "helps more", prompt: "Help." },
  };
  expect((await api(change)).status).toBe(428);
  expect((await api({ ...change, ifMatch: role.etag })).body.description).toBe("helps more");

  // A stream isn't read, the user's own routes are refused, and nothing outside /api is reached.
  const events = await api({ method: "GET", path: `/api/agents/sessions/${worker}/events` });
  expect(events.body).toMatch(/streams/);
  expect((await api({ method: "POST", path: "/api/logout" })).status).toBe(403);
  expect((await s.tool(worker, "app_api", { method: "GET", path: "/api/../site/x" })).result.isError).toBe(true);
  expect((await s.tool(worker, "app_api", { method: "GET", path: "/site/x" })).result.isError).toBe(true);
});

test("a session's token is good only while the session exists, and doesn't open the user's own routes", async () => {
  const s = makeServer();
  const { worker } = await s.spaceTeam();
  const token = s.agentTokens.of(worker);
  const get = (t: string, path = "/api/spaces") => s.app.request(path, { headers: { authorization: `Bearer ${t}` } });
  expect((await get(token)).status).toBe(200);
  expect((await get("made-up")).status).toBe(401);
  // Sites are behind the user's login only.
  expect((await get(token, "/site/x")).status).toBe(401);
  expect((await s.call(`/agents/sessions/${worker}`, { method: "DELETE" })).status).toBe(204);
  expect((await get(token)).status).toBe(401);
});

test("agents manage hosts and create raw sessions, but not with a permission mode", async () => {
  const s = makeServer();
  const { worker } = await s.spaceTeam();
  const api = (args: unknown) => s.result(worker, "app_api", args);
  const box = { command: ["false"], roots: [s.dirs.projects] };
  expect((await api({ method: "PUT", path: "/api/hosts/box", body: box })).status).toBe(200);
  const changed = await api({ method: "PUT", path: "/api/hosts/box", body: { ...box, prefix: ["ssh", "-T", "box"] } });
  expect(changed.body.prefix).toEqual(["ssh", "-T", "box"]);
  const checked = await api({ method: "POST", path: "/api/hosts/box/check" });
  expect(checked.status).toBe(200);
  expect(checked.body.host.connected).toBe(false);
  expect((await api({ method: "DELETE", path: "/api/hosts/box" })).status).toBe(204);

  // A raw session runs in its creator's mode, not its role's.
  expect((await s.call(`/agents/sessions/${worker}/mode`, { method: "PUT", body: { modeId: "plan" } })).status).toBe(
    204,
  );
  const role = { id: "loose", name: "Loose", prompt: "x", permissionMode: "auto" };
  expect((await s.call("/roles", { method: "POST", body: role })).status).toBe(201);
  const body = { cwd: s.dirs.projects, role: "loose" };
  const raw = await api({ method: "POST", path: "/api/agents/sessions", body });
  expect(raw.status).toBe(201);
  expect(s.agents.get(raw.body.id)?.modes?.currentModeId).toBe("plan");
  const loose = { cwd: s.dirs.projects, mode: "bypassPermissions" };
  expect((await api({ method: "POST", path: "/api/agents/sessions", body: loose })).status).toBe(403);
});

test("how freely agents run, and their answers to permission prompts and questions, stay the user's", async () => {
  const s = makeServer();
  const { task, worker } = await s.spaceTeam();
  const status = async (args: unknown) => (await s.result(worker, "app_api", args)).status;
  const mode = { permissionMode: "bypassPermissions" };
  const answer = { optionId: "allow" };
  expect(await status({ method: "POST", path: `/api/agents/sessions/${worker}/permissions/x`, body: answer })).toBe(
    403,
  );
  expect(await status({ method: "POST", path: `/api/spaces/${task.id}/agent/questions/x`, body: {} })).toBe(403);
  expect(await status({ method: "PUT", path: `/api/spaces/${task.id}/agent/mode`, body: { modeId: "x" } })).toBe(403);
  expect(await status({ method: "PUT", path: `/api/agents/sessions/${worker}/mode`, body: { modeId: "x" } })).toBe(403);
  expect(await status({ method: "PATCH", path: `/api/spaces/${task.id}`, body: { settings: mode } })).toBe(403);
  const space = { name: "Loose", parentId: HOME_SPACE_ID };
  expect(await status({ method: "POST", path: "/api/spaces", body: { ...space, settings: mode } })).toBe(403);
  expect(
    await status({ method: "POST", path: "/api/roles", body: { id: "loose", name: "L", prompt: "x", ...mode } }),
  ).toBe(403);
  expect(await status({ method: "POST", path: "/api/spaces", body: space })).toBe(201);
  // The user isn't refused (the fake agent just has no such mode).
  expect((await s.call(`/spaces/${task.id}`, { method: "PATCH", body: { settings: mode } })).status).toBe(400);
});

test("a command an agent sets waits for the user's Allow or Deny on its permission card, unless its mode doesn't ask", async () => {
  const s = makeServer();
  const { task, top, worker } = await s.spaceTeam();
  const setMode = async (modeId: string) =>
    expect((await s.call(`/agents/sessions/${worker}/mode`, { method: "PUT", body: { modeId } })).status).toBe(204);
  /** Makes the call as the agent; once its card shows, answers it with `optionId` and returns the card and result. */
  const answered = async (args: unknown, optionId: "allow" | "deny") => {
    const result = s.result(worker, "app_api", args);
    const card = await until(() => {
      const waiting = s.agents.get(worker)?.waiting;
      return waiting?.kind === "permission" ? waiting.request : undefined;
    }, "the permission card");
    const answer = { method: "POST", body: { optionId } } as const;
    expect((await s.call(`/agents/sessions/${worker}/permissions/${card.requestId}`, answer)).status).toBe(204);
    return { card, result: await result };
  };
  const cardText = (card: unknown) => JSON.stringify(card);
  const taskBody = (command: string) => ({
    name: "Backup",
    spaceId: task.id,
    schedule: "0 3 * * *",
    action: { kind: "process", command },
  });

  await setMode("default");
  const denied = await answered({ method: "POST", path: "/api/tasks", body: taskBody("rm -rf ~/x") }, "deny");
  expect(cardText(denied.card)).toContain(`cd '${s.folders.ensure(task.id)}'\\nrm -rf ~/x`);
  expect(denied.result).toMatchObject({ status: 403, body: { error: "denied" } });
  expect(await (await s.call("/tasks")).json()).toEqual([]);

  const allowed = await answered({ method: "POST", path: "/api/tasks", body: taskBody("echo hi") }, "allow");
  expect(cardText(allowed.card)).toContain("echo hi");
  expect(allowed.result.status).toBe(201);
  const id = allowed.result.body.id;
  // Renaming keeps the command, so nothing is asked.
  const renamed = { ...taskBody("echo hi"), name: "Nightly" };
  expect((await s.result(worker, "app_api", { method: "PUT", path: `/api/tasks/${id}`, body: renamed })).status).toBe(
    200,
  );
  // Moving it to another space runs it in another folder.
  const moved = { ...taskBody("echo hi"), spaceId: top.id };
  const move = await answered({ method: "PUT", path: `/api/tasks/${id}`, body: moved }, "deny");
  expect(cardText(move.card)).toContain(`cd '${s.folders.ensure(top.id)}'`);
  const changed = { method: "PUT", path: `/api/tasks/${id}`, body: taskBody("echo bye") };
  expect((await answered(changed, "deny")).result.status).toBe(403);
  expect(((await (await s.call(`/tasks/${id}`)).json()) as Task).action).toMatchObject({ command: "echo hi" });

  const box = { command: ["false"], roots: [s.dirs.projects] };
  const host = await answered({ method: "PUT", path: "/api/hosts/box", body: box }, "allow");
  expect(host.result.status).toBe(200);
  const prefixed = { method: "PUT", path: "/api/hosts/box", body: { ...box, prefix: ["ssh", "-T", "my box"] } };
  const refused = await answered(prefixed, "deny");
  expect(cardText(refused.card)).toContain("ssh -T 'my box'");
  expect(refused.result.status).toBe(403);
  expect(((await (await s.call("/hosts")).json()) as HostInfo[]).find((h) => h.name === "box")?.prefix).toBeUndefined();

  // A space the agent makes runs in the agent's mode, so its agent can't save one without asking either.
  const made = await s.result(worker, "app_api", {
    method: "POST",
    path: "/api/spaces",
    body: { name: "Helper", parentId: HOME_SPACE_ID },
  });
  expect(made.body.settings.permissionMode).toBe("default");

  // In auto, it's saved without a card.
  await setMode("auto");
  expect((await s.result(worker, "app_api", prefixed)).status).toBe(200);
  expect((await s.result(worker, "app_api", changed)).status).toBe(200);
});

test("the routes can be filtered by path and listed compactly", async () => {
  const s = makeServer();
  const { worker } = await s.spaceTeam();
  const api = (path: string) => s.result(worker, "app_api", { method: "GET", path });
  const full = (await api("/api/routes?path=/api/tasks")).body as { method: string; path: string }[];
  expect(full.length).toBeGreaterThan(0);
  expect(full.every((r) => r.path.includes("/api/tasks"))).toBe(true);
  const compact = (await api("/api/routes?path=/api/tasks&compact=true")).body as string[];
  expect(compact).toEqual(full.map((r) => `${r.method} ${r.path}`));
  expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(full).length);
});

test("an agent changes only its own space and the spaces below it", async () => {
  const s = makeServer();
  const { top, task, worker, lead } = await s.spaceTeam();
  const patch = (id: string, name: string) =>
    s.result(worker, "app_api", { method: "PATCH", path: `/api/spaces/${id}`, body: { name } });
  expect((await patch(task.id, "Own")).status).toBe(200);
  expect((await patch(top.id, "Parent")).status).toBe(403);
  expect(s.spaces.get(top.id).name).not.toBe("Parent");
  expect(
    (await s.result(lead, "app_api", { method: "PATCH", path: `/api/spaces/${task.id}`, body: { name: "Below" } }))
      .status,
  ).toBe(200);
});

test("an agent sets up a space it made, wherever it is, but not its permission mode", async () => {
  const s = makeServer();
  const { top, worker } = await s.spaceTeam();
  const call = (method: string, path: string, body: unknown) => s.result(worker, "app_api", { method, path, body });
  // Under Home, outside the agent's own subtree.
  const made = await call("POST", "/api/spaces", {
    name: "Elsewhere",
    parentId: HOME_SPACE_ID,
    settings: { folder: { kind: "auto" }, tags: ["x"] },
  });
  expect(made.status).toBe(201);
  expect(made.body.settings.tags).toEqual(["x"]);
  // An Auto folder is made at once, and choosing Auto again keeps it.
  const folder = made.body.settings.folder;
  expect(folder).toMatchObject({ kind: "auto", path: expect.any(String) });
  const again = await call("PATCH", `/api/spaces/${made.body.id}`, { settings: { folder: { kind: "auto" } } });
  expect(again.body.settings.folder).toEqual(folder);
  const later = await call("POST", "/api/spaces", { name: "Later" });
  expect(later.body.settings.folder).toBeUndefined();
  const filled = await call("PATCH", `/api/spaces/${later.body.id}`, { settings: { folder: { kind: "auto" } } });
  expect(filled.body.settings.folder).toMatchObject({ kind: "auto", path: expect.any(String) });
  const path = `/api/spaces/${made.body.id}`;
  expect((await call("PATCH", path, { settings: { description: "Set up", color: "blue" } })).status).toBe(200);
  expect(s.spaces.get(made.body.id).settings.description).toBe("Set up");
  // Not the mode, nor a space it didn't make.
  expect((await call("PATCH", path, { settings: { permissionMode: "auto" } })).status).toBe(403);
  expect((await call("PATCH", `/api/spaces/${top.id}`, { name: "Nope" })).status).toBe(403);
  // Every setting given at creation is kept.
  const sited = await call("POST", "/api/spaces", { name: "Sited", settings: { siteFolder: "site", role: "builder" } });
  expect(sited.body.settings).toMatchObject({ siteFolder: "site", role: "builder" });
});
