import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME_SPACE_ID, Space } from "@meatspace/shared";
import { Hono } from "hono";
import { generateSignedCookie } from "hono/cookie";
import { afterEach, expect, test } from "vitest";
import { requireSession } from "../auth/middleware";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { makeServer, stopServers } from "../chain/testing/server";
import { SpaceDefaultsSetting } from "../spaces/defaults";
import { spaceDefaultsRoutes } from "../spaces/routes";

// QA flows for task 172: agents use the app's own HTTP API through the app_api tool, with their session's token.

afterEach(stopServers);

type Route = { method: string; path: string; query?: unknown; body?: unknown };

test("an agent does what the UI does across spaces, Admin settings, roles, tasks, notifications and terminals", async () => {
  const s = makeServer();
  const { task, worker } = await s.spaceTeam();
  const api = (args: unknown) => s.result(worker, "app_api", args);

  // Spaces: create, rename, move, settings, delete; the user sees each.
  const made = await api({ method: "POST", path: "/api/spaces", body: { name: "Scratch" } });
  expect(made.status).toBe(201);
  const id = Space.parse(made.body).id;
  const moved = await api({ method: "POST", path: `/api/spaces/${id}/move`, body: { parentId: task.id } });
  expect(moved.status, JSON.stringify(moved)).toBe(200);
  expect(Space.parse(await (await s.call(`/spaces/${id}`)).json()).parentId).toBe(task.id);
  const described = await api({
    method: "PATCH",
    path: `/api/spaces/${id}`,
    body: { settings: { description: "for QA", hearAboutSubspaces: { mode: "never" } } },
  });
  expect(described.status).toBe(200);
  expect(described.body.settings.description).toBe("for QA");
  expect((await api({ method: "GET", path: `/api/spaces/${id}/deletion` })).body).toEqual({
    subspaces: 0,
    files: false,
  });
  expect((await api({ method: "DELETE", path: `/api/spaces/${id}?files=true` })).status).toBe(204);
  expect((await s.call(`/spaces/${id}`)).status).toBe(404);

  // Admin › Reporting.
  const summarizer = (await api({ method: "GET", path: "/api/reporting/summarizer" })).body;
  const set = await api({
    method: "PUT",
    path: "/api/reporting/summarizer",
    body: { ...summarizer, model: "haiku-qa" },
  });
  expect(set.status, JSON.stringify(set)).toBe(200);
  expect(((await (await s.call("/reporting/summarizer")).json()) as { model: string }).model).toBe("haiku-qa");

  // Roles: create, make default, delete.
  const role = await api({ method: "POST", path: "/api/roles", body: { id: "qa-role", name: "QA", prompt: "x" } });
  expect(role.status).toBe(201);
  expect((await api({ method: "PUT", path: "/api/roles/qa-role/default" })).status).toBe(204);
  expect((await api({ method: "DELETE", path: "/api/roles/qa-role/default" })).status).toBe(204);
  expect((await api({ method: "DELETE", path: "/api/roles/qa-role", ifMatch: role.etag })).status).toBe(204);

  // Tasks.
  const t = await api({
    method: "POST",
    path: "/api/tasks",
    body: { name: "Nightly", spaceId: task.id, schedule: "0 3 * * *", action: { kind: "prompt", text: "hi" } },
  });
  expect(t.status, JSON.stringify(t)).toBe(201);
  const listed = await api({ method: "GET", path: `/api/tasks?space=${task.id}` });
  expect(listed.body.map((x: { id: string }) => x.id)).toContain(t.body.id);
  expect((await api({ method: "DELETE", path: `/api/tasks/${t.body.id}` })).status).toBe(204);

  // Notifications.
  const n = await api({ method: "PATCH", path: "/api/notifications", body: { events: { "turn-ended": false } } });
  expect([200, 400]).toContain(n.status);
  const n2 = await api({ method: "PATCH", path: "/api/notifications", body: { pushover: { userKey: "u-qa" } } });
  expect(n2.status, JSON.stringify(n2)).toBe(200);

  // Terminals.
  const term = await api({ method: "POST", path: "/api/terminals", body: { spaceId: task.id, name: "qa" } });
  expect(term.status, JSON.stringify(term)).toBe(201);
  expect(
    (await api({ method: "PATCH", path: `/api/terminals/${term.body.id}`, body: { name: "qa2" } })).body.name,
  ).toBe("qa2");
  expect((await api({ method: "DELETE", path: `/api/terminals/${term.body.id}` })).status).toBe(204);

  // Bad input comes back as the route's own error, not a tool failure.
  expect((await api({ method: "POST", path: "/api/tasks", body: { name: "" } })).status).toBe(400);
  expect((await api({ method: "GET", path: "/api/nope" })).status).toBe(404);
});

test("the route list says what each route takes, including the activity feed's query", async () => {
  const s = makeServer();
  const { worker } = await s.spaceTeam();
  const routes = (await s.result(worker, "app_api", { method: "GET", path: "/api/routes" })).body as Route[];
  const route = (method: string, path: string) => routes.find((r) => r.method === method && r.path === path);
  // Routes refused to agents aren't offered.
  for (const [m, p] of [
    ["PUT", "/api/agents/sessions/:id/mode"],
    ["POST", "/api/spaces/:id/agent/permissions/:requestId"],
  ] as const)
    expect(route(m, p)).toBeUndefined();
  // Hosts and raw sessions are open to agents.
  expect(route("PUT", "/api/hosts/:name")?.body).toBeTruthy();
  expect(route("POST", "/api/hosts/:name/check")).toBeTruthy();
  expect(route("POST", "/api/agents/sessions")?.body).toBeTruthy();
  expect(route("GET", "/api/tasks")?.query).toBeTruthy();
  // The activity feed pages with after/limit/latest/space/before.
  const props = (r?: Route) => Object.keys((r?.query as { properties?: object } | undefined)?.properties ?? {});
  expect(props(route("GET", "/api/activity")).sort()).toEqual(["after", "before", "latest", "limit", "space"]);
  expect(props(route("GET", "/api/activity/sessions/:id")).sort()).toEqual(["after", "before", "latest", "limit"]);
  // And a bad query is still the route's 400.
  const bad = await s.result(worker, "app_api", { method: "GET", path: "/api/activity?limit=abc" });
  expect(bad.status).toBe(400);
  const page = await s.result(worker, "app_api", { method: "GET", path: `/api/activity/sessions/${worker}?limit=1` });
  expect(page.status).toBe(200);
  expect(page.body.events.length).toBeLessThanOrEqual(1);
});

test("paths that leave /api are refused, however they're spelled", async () => {
  const s = makeServer();
  const { worker } = await s.spaceTeam();
  for (const path of ["/api/%2e%2e/site/x", "/api/./../site/x", "/api/x/../../site/x"])
    expect((await s.tool(worker, "app_api", { method: "GET", path })).result.isError, path).toBe(true);
  // An encoded slash stays inside /api and finds nothing.
  const enc = await s.result(worker, "app_api", { method: "GET", path: "/api/..%2fsite/x" });
  expect(enc.status).toBe(404);
});

test("an agent edits a role only keeping its permission mode as it is", async () => {
  const s = makeServer();
  const { worker } = await s.spaceTeam();
  const api = (args: unknown) => s.result(worker, "app_api", args);
  const role = async (id: string) => (await (await s.call(`/roles/${id}`)).json()) as { permissionMode?: string };
  // The user's role starts agents in plan mode.
  const made = await s.call("/roles", {
    method: "POST",
    body: { id: "planner", name: "Planner", prompt: "Plan.", permissionMode: "plan" },
  });
  expect(made.status).toBe(201);
  const ifMatch = made.headers.get("etag") as string;
  const put = (body: object) =>
    api({ method: "PUT", path: "/api/roles/planner", ifMatch, body: { name: "Planner", prompt: "Plan.", ...body } });
  // Dropping it, or changing it, is refused and nothing changes.
  expect((await put({ description: "tweaked" })).status).toBe(403);
  expect((await put({ description: "tweaked", permissionMode: "bypassPermissions" })).status).toBe(403);
  expect(await role("planner")).toMatchObject({ permissionMode: "plan", description: "" });
  // Keeping it, the edit goes through.
  const kept = await put({ description: "tweaked", permissionMode: "plan" });
  expect(kept.status).toBe(200);
  expect(await role("planner")).toMatchObject({ permissionMode: "plan", description: "tweaked" });

  // A role without a mode: an agent edits it, but can't give it one.
  const plain = await api({ method: "POST", path: "/api/roles", body: { id: "plain", name: "Plain", prompt: "x" } });
  const putPlain = (body: object, etag = plain.etag) =>
    api({ method: "PUT", path: "/api/roles/plain", ifMatch: etag, body: { name: "Plain", prompt: "x", ...body } });
  expect((await putPlain({ permissionMode: "bypassPermissions" })).status).toBe(403);
  expect((await putPlain({ description: "d" })).status).toBe(200);
  expect((await role("plain")).permissionMode).toBeUndefined();
  // A role that isn't there is still a 404, with a mode or without.
  const ghost = { method: "PUT", path: "/api/roles/ghost", ifMatch: "x", body: { name: "G", prompt: "x" } };
  expect((await api(ghost)).status).toBe(404);
  // The user still sets modes freely.
  const user = await s.call("/roles/planner", {
    method: "PUT",
    headers: { "if-match": kept.etag },
    body: { name: "Planner", prompt: "Plan." },
  });
  expect(user.status).toBe(200);
  expect((await role("planner")).permissionMode).toBeUndefined();
});

test("an agent changes Admin's defaults for new spaces keeping the permission mode, and can't change the mode", async () => {
  // The chain test server doesn't mount space defaults, so this mounts the real routes behind the real middleware.
  const auth = await makeTestAuth();
  const dir = mkdtempSync(join(tmpdir(), "meatspace-qa172-"));
  const defaults = new SpaceDefaultsSetting(dir);
  const agents = { sessionOf: (t: string) => (t === "agent-token" ? "session-1" : undefined) };
  const app = new Hono()
    .use("/api/*", requireSession(auth, { agents }))
    .route("/api/settings/space-defaults", spaceDefaultsRoutes(defaults));
  const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);
  const put = (body: unknown, as: "agent" | "user") =>
    app.request("/api/settings/space-defaults", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...(as === "agent" ? { authorization: "Bearer agent-token" } : { cookie }),
      },
      body: JSON.stringify(body),
    });
  const current = defaults.get();
  const { permissionMode: _mode, ...withoutMode } = current;
  // Keeping the mode, the agent changes the rest; leaving it out is the schema's 400, changing it a 403.
  const agentPut = await put({ ...current, model: "sonnet", hearAboutSubspaces: { mode: "never" } }, "agent");
  expect(agentPut.status).toBe(200);
  expect(defaults.get()).toMatchObject({ model: "sonnet", hearAboutSubspaces: { mode: "never" } });
  expect((await put({ ...withoutMode, model: "x" }, "agent")).status).toBe(400);
  expect((await put({ ...current, permissionMode: "bypassPermissions" }, "agent")).status).toBe(403);
  expect(defaults.get()).toMatchObject({ permissionMode: current.permissionMode, model: "sonnet" });
  // The user changes the mode.
  expect((await put({ ...current, permissionMode: "plan" }, "user")).status).toBe(200);
  expect(defaults.get().permissionMode).toBe("plan");
});

test("a token is refused once its session is gone, and an agent's token works only as a bearer, not a cookie", async () => {
  const s = makeServer();
  const { worker, lead } = await s.spaceTeam();
  const token = s.agentTokens.of(worker);
  expect(s.agentTokens.of(worker)).toBe(token);
  expect(s.agentTokens.of(lead)).not.toBe(token);
  const req = (headers: Record<string, string>) => s.app.request("/api/spaces", { headers });
  expect((await req({ authorization: `Bearer ${token}` })).status).toBe(200);
  expect((await req({ authorization: `bearer ${token}` })).status).toBe(401);
  expect((await req({ cookie: `${SESSION_COOKIE}=${token}` })).status).toBe(401);
  // One agent can end another session through the API; that session's token dies with it.
  expect((await s.result(lead, "app_api", { method: "DELETE", path: `/api/agents/sessions/${worker}` })).status).toBe(
    204,
  );
  expect((await req({ authorization: `Bearer ${token}` })).status).toBe(401);
  // The user's own routes refuse a live agent's token outright.
  const leadToken = s.agentTokens.of(lead);
  const post = (path: string, body: unknown) =>
    s.app.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${leadToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  expect((await post("/api/account/password", { current: "x", password: "yyyyyyyyyyyy" })).status).toBe(403);
  expect((await s.call(`/spaces/${HOME_SPACE_ID}`)).status).toBe(200);
});

// QA flows for task 176: agents manage hosts and create raw sessions, but still never pick permission modes.

test("an agent adds, lists, changes, checks and deletes a host, and bad input is the route's own error", async () => {
  const s = makeServer();
  const { worker } = await s.spaceTeam();
  const api = (args: unknown) => s.result(worker, "app_api", args);
  const routes = (await api({ method: "GET", path: "/api/routes" })).body as Route[];
  expect(routes.some((r) => r.method === "DELETE" && r.path === "/api/hosts/:name")).toBe(true);
  const box = { command: ["false"], roots: [s.dirs.projects] };
  expect((await api({ method: "PUT", path: "/api/hosts/qa-box", body: box })).status).toBe(200);
  // The user sees what the agent added.
  expect(JSON.stringify(await (await s.call("/hosts")).json())).toContain("qa-box");
  const changed = await api({ method: "PUT", path: "/api/hosts/qa-box", body: { ...box, roots: ["/tmp"] } });
  expect(changed.status).toBe(200);
  expect(JSON.stringify(await (await s.call("/hosts")).json())).toContain('"/tmp"');
  const checked = await api({ method: "POST", path: "/api/hosts/qa-box/check" });
  expect(checked.status, JSON.stringify(checked)).toBe(200);
  expect(checked.body.host.connected).toBe(false);
  // Bad bodies and names are refused the same as for the user.
  expect((await api({ method: "PUT", path: "/api/hosts/qa-box", body: { command: "nope" } })).status).toBe(400);
  expect((await api({ method: "PUT", path: "/api/hosts/bad%20name", body: box })).status).toBe(400);
  expect([404, 400]).toContain((await api({ method: "POST", path: "/api/hosts/ghost/check" })).status);
  expect((await api({ method: "DELETE", path: "/api/hosts/qa-box" })).status).toBe(204);
  expect(JSON.stringify(await (await s.call("/hosts")).json())).not.toContain("qa-box");
});

test("an agent's raw session runs in the agent's own mode, through sleep and a restart, and can't be given a mode", async () => {
  const s = makeServer();
  const { worker } = await s.spaceTeam();
  const api = (args: unknown) => s.result(worker, "app_api", args);
  const modeOf = async (srv: typeof s, id: string) =>
    ((await (await srv.call(`/agents/sessions/${id}/mode`)).json()) as { currentModeId?: string } | null)
      ?.currentModeId;
  // The user puts the agent in acceptEdits; the role says plan (stricter) and another says auto (looser).
  expect(
    (await s.call(`/agents/sessions/${worker}/mode`, { method: "PUT", body: { modeId: "acceptEdits" } })).status,
  ).toBe(204);
  for (const [id, permissionMode] of [
    ["strict", "plan"],
    ["loose", "auto"],
  ])
    expect(
      (await s.call("/roles", { method: "POST", body: { id, name: id, prompt: "x", permissionMode } })).status,
    ).toBe(201);
  let loose = "";
  for (const role of ["strict", "loose", undefined]) {
    const raw = await api({ method: "POST", path: "/api/agents/sessions", body: { cwd: s.dirs.projects, role } });
    expect(raw.status, JSON.stringify(raw)).toBe(201);
    expect(await modeOf(s, raw.body.id), String(role)).toBe("acceptEdits");
    if (role === "loose") loose = raw.body.id;
  }
  // Sleep and wake keep it.
  expect((await s.call(`/agents/sessions/${loose}/sleep`, { method: "POST" })).status).toBe(200);
  expect((await s.call(`/agents/sessions/${loose}/wake`, { method: "POST" })).status).toBe(200);
  expect(await modeOf(s, loose)).toBe("acceptEdits");

  // Any mode in the body is refused, even the agent's own, and no session is made.
  const before = (await (await s.call("/agents/sessions")).json()) as unknown[];
  for (const mode of ["auto", "acceptEdits", "plan"])
    expect(
      (await api({ method: "POST", path: "/api/agents/sessions", body: { cwd: s.dirs.projects, mode } })).status,
    ).toBe(403);
  expect(((await (await s.call("/agents/sessions")).json()) as unknown[]).length).toBe(before.length);
  // The user still picks the mode, and the role's applies when they don't.
  const user = await s.call("/agents/sessions", { method: "POST", body: { cwd: s.dirs.projects, mode: "plan" } });
  expect(user.status).toBe(201);
  expect(await modeOf(s, ((await user.json()) as { id: string }).id)).toBe("plan");
  const byRole = await s.call("/agents/sessions", { method: "POST", body: { cwd: s.dirs.projects, role: "loose" } });
  expect(await modeOf(s, ((await byRole.json()) as { id: string }).id)).toBe("auto");

  // A restart keeps the agent's raw session in the agent's mode.
  await stopServers();
  const again = makeServer(s.dirs);
  await again.call(`/agents/sessions/${loose}/wake`, { method: "POST" });
  expect(await modeOf(again, loose)).toBe("acceptEdits");
});

test("agents can't answer any permission prompt or question, on sessions or spaces, nor set modes", async () => {
  const s = makeServer();
  const { task, worker } = await s.spaceTeam();
  const status = async (method: string, path: string, body: unknown) =>
    (await s.result(worker, "app_api", { method, path, body })).status;
  const routes = (await s.result(worker, "app_api", { method: "GET", path: "/api/routes" })).body as Route[];
  for (const [m, p, body] of [
    ["POST", `/api/agents/sessions/${worker}/permissions/x`, { optionId: "allow" }],
    ["POST", `/api/agents/sessions/${worker}/questions/x`, {}],
    ["POST", `/api/spaces/${task.id}/agent/permissions/x`, { optionId: "allow" }],
    ["POST", `/api/spaces/${task.id}/agent/questions/x`, {}],
    ["PUT", `/api/spaces/${task.id}/agent/mode`, { modeId: "plan" }],
    ["PUT", `/api/agents/sessions/${worker}/mode`, { modeId: "plan" }],
    ["PATCH", `/api/spaces/${task.id}`, { settings: { permissionMode: "plan" } }],
    ["POST", "/api/spaces", { name: "L", settings: { permissionMode: "plan" } }],
    ["POST", "/api/roles", { id: "l", name: "L", prompt: "x", permissionMode: "plan" }],
    ["POST", "/api/agents/sessions", { cwd: s.dirs.projects, mode: "plan" }],
  ] as const)
    expect(await status(m, p, body), `${m} ${p}`).toBe(403);
  // None of the answer or mode routes are offered.
  for (const p of [
    "/api/agents/sessions/:id/permissions/:requestId",
    "/api/agents/sessions/:id/questions/:requestId",
    "/api/spaces/:id/agent/permissions/:requestId",
    "/api/spaces/:id/agent/questions/:requestId",
    "/api/spaces/:id/agent/mode",
    "/api/agents/sessions/:id/mode",
  ])
    expect(
      routes.some((r) => r.path === p && r.method !== "GET"),
      p,
    ).toBe(false);
});
