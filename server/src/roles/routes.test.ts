import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Role, RoleList } from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { expect, test } from "vitest";
import { makeTestAgents } from "../agents/testing/fake";
import { createApp } from "../app";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { FakeTerminalBackend } from "../terminals/testing/fake";

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);

function makeServer() {
  const deps = makeTestAgents();
  const app = createApp({ auth, ...deps, terminals: new FakeTerminalBackend() });
  const call = (path: string, init: Omit<RequestInit, "body"> & { body?: unknown } = {}) =>
    app.request(`/api/roles${path}`, {
      ...init,
      headers: { cookie, "content-type": "application/json", ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  return { ...deps, app, call };
}

const reviewer = { id: "reviewer", name: "Reviewer", description: "Reviews", tools: ["Read"], prompt: "Review." };

test("needs a session cookie", async () => {
  expect((await makeServer().app.request("/api/roles")).status).toBe(401);
});

test("create, get, update and delete through the API, with versions as ETags", async () => {
  const { call, roles } = makeServer();
  const created = await call("", { method: "POST", body: reviewer });
  expect(created.status).toBe(201);
  const role = Role.parse(await created.json());
  expect(created.headers.get("etag")).toBe(`"${role.version}"`);
  expect((await call("", { method: "POST", body: reviewer })).status).toBe(409);

  const got = await call("/reviewer");
  expect(got.headers.get("etag")).toBe(`"${role.version}"`);
  expect(Role.parse(await got.json())).toEqual(role);
  expect(RoleList.parse(await (await call("")).json())).toEqual([role]);
  expect(readFileSync(join(roles.dir, "reviewer.md"), "utf8")).toContain("tools: Read");

  const update = { ...reviewer, id: undefined, model: "sonnet" };
  // An update must say which version it loaded.
  expect((await call("/reviewer", { method: "PUT", body: update })).status).toBe(428);
  const put = await call("/reviewer", { method: "PUT", body: update, headers: { "if-match": `"${role.version}"` } });
  expect(put.status).toBe(200);
  const updated = Role.parse(await put.json());
  expect(updated.model).toBe("sonnet");
  // The old version is stale now, for update and delete alike.
  for (const method of ["PUT", "DELETE"])
    expect((await call("/reviewer", { method, body: update, headers: { "if-match": role.version } })).status).toBe(412);

  expect((await call("/reviewer", { method: "DELETE", headers: { "if-match": updated.version } })).status).toBe(204);
  expect((await call("/reviewer")).status).toBe(404);
  expect((await call("/reviewer", { method: "DELETE", headers: { "if-match": updated.version } })).status).toBe(404);
});

test("bad ids and bodies are 400s", async () => {
  const { call } = makeServer();
  for (const id of ["Bad", "-x", "a_b", "../x", "", "a".repeat(253)])
    expect((await call("", { method: "POST", body: { ...reviewer, id } })).status).toBe(400);
  expect((await call("/Bad")).status).toBe(400);
  expect((await call("/x..y", { method: "DELETE", headers: { "if-match": "v" } })).status).toBe(400);
  expect((await call("", { method: "POST", body: { ...reviewer, name: "" } })).status).toBe(400);
  expect((await call("", { method: "POST", body: { ...reviewer, tools: "Read" } })).status).toBe(400);
  expect(
    (await call("", { method: "POST", headers: { "content-type": "application/json" }, body: undefined })).status,
  ).toBe(400);
});

test("a broken file is listed with its error", async () => {
  const { call, roles } = makeServer();
  await call("", { method: "POST", body: reviewer });
  writeFileSync(join(roles.dir, "broken.md"), "---\nname: [x\n---\n");
  const list = RoleList.parse(await (await call("")).json());
  expect(list.map((r) => r.id)).toEqual(["broken", "reviewer"]);
  expect(list[0]).toMatchObject({ error: expect.stringContaining("frontmatter") });
});

test("PUT /:id/default makes a role the default, kept in Meatspace's settings", async () => {
  const { call } = makeServer();
  await call("", { method: "POST", body: reviewer });
  expect((await call("/missing/default", { method: "PUT" })).status).toBe(404);
  expect((await call("/reviewer/default", { method: "PUT" })).status).toBe(204);
  expect(RoleList.parse(await (await call("")).json())).toMatchObject([{ id: "reviewer", default: true }]);
  expect(Role.parse(await (await call("/reviewer")).json()).default).toBe(true);
});

test("DELETE /:id/default leaves no default, and only if that role was it", async () => {
  const { call } = makeServer();
  await call("", { method: "POST", body: reviewer });
  await call("", { method: "POST", body: { ...reviewer, id: "builder" } });
  await call("/reviewer/default", { method: "PUT" });
  expect((await call("/builder/default", { method: "DELETE" })).status).toBe(204);
  expect(Role.parse(await (await call("/reviewer")).json()).default).toBe(true);
  expect((await call("/reviewer/default", { method: "DELETE" })).status).toBe(204);
  expect(Role.parse(await (await call("/reviewer")).json()).default).toBeUndefined();
});
