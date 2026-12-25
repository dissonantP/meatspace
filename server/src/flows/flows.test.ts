import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Flow, FlowChange, type FlowDefinition, FlowList, FlowPrompt } from "@meatspace/shared";
import { transform } from "esbuild";
import { generateSignedCookie } from "hono/cookie";
import { expect, test } from "vitest";
import { makeTestAgents } from "../agents/testing/fake";
import { createApp } from "../app";
import { SESSION_COOKIE } from "../auth/session";
import { makeTestAuth } from "../auth/testing";
import { RoleStore } from "../roles/store";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import { flowPrompt } from "./prompt";
import { FlowStore } from "./store";

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);

async function makeServer() {
  const deps = makeTestAgents();
  const dataDir = await mkdtemp(join(tmpdir(), "flows-"));
  const flows = new FlowStore(dataDir);
  const app = createApp({ auth, ...deps, flows, terminals: new FakeTerminalBackend() });
  const call = (path: string, init: Omit<RequestInit, "body"> & { body?: unknown } = {}) =>
    app.request(`/api/flows${path}`, {
      ...init,
      headers: { cookie, "content-type": "application/json", ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const create = async (name: string, from?: string) =>
    Flow.parse(await (await call("", { method: "POST", body: { name, from } })).json());
  return { ...deps, app, call, create, flows, dataDir };
}

const at = { x: 0, y: 0 };

/** Cook (one of the user's roles) and a critic described in the flow, then an ask step. */
const dinner = (base: FlowDefinition): FlowDefinition => ({
  ...base,
  nodes: [
    { id: "start", type: "start", position: at, data: {} },
    { id: "cook", type: "subAgent", position: at, data: { prompt: "Suggest dinners", commandFilePath: "role:cook" } },
    {
      id: "critic",
      type: "subAgent",
      name: "critic",
      position: at,
      data: { prompt: "Pick one", agentDefinition: "You are picky", model: "haiku" },
    },
    {
      id: "check",
      type: "askUserQuestion",
      position: at,
      data: { questionText: "Save it?", options: [{ label: "Save" }, { label: "Skip" }] },
    },
    { id: "end", type: "end", position: at, data: {} },
  ],
  connections: [
    { id: "1", from: "start", to: "cook" },
    { id: "2", from: "cook", to: "critic" },
    { id: "3", from: "critic", to: "check" },
    { id: "4", from: "check", to: "end", fromPort: "branch-0" },
  ],
});

test("needs a session cookie", async () => {
  const { app } = await makeServer();
  expect((await app.request("/api/flows")).status).toBe(401);
});

test("create, save, rename, duplicate and delete, with versions", async () => {
  const { call, create } = await makeServer();
  const made = await create("dinner");
  expect(made.id).toBe("dinner");
  const saved = await call("/dinner", {
    method: "PUT",
    body: { ...dinner(made.definition), id: "elsewhere" },
    headers: { "if-match": made.version },
  });
  const flow = Flow.parse(await saved.json());
  // The id is the file's, whatever the editor sends.
  expect([flow.id, flow.definition.id, flow.definition.nodes.length]).toEqual(["dinner", "dinner", 5]);
  const stale = await call("/dinner", { method: "PUT", body: flow.definition, headers: { "if-match": made.version } });
  expect(stale.status).toBe(412);

  const renamed = await call("/dinner", {
    method: "PATCH",
    body: { name: "supper" },
    headers: { "if-match": flow.version },
  });
  const change = FlowChange.parse(await renamed.json());
  expect(change).toEqual({ id: "dinner", version: change.version, changed: ["name"] });
  const supper = Flow.parse(await (await call("/dinner")).json());
  expect([supper.version, supper.definition.name]).toEqual([change.version, "supper"]);
  // The old name is free again, but its id stays taken.
  const copy = await create("dinner", "dinner");
  expect([copy.id, copy.definition.nodes.length]).toEqual(["dinner-2", 5]);
  expect(FlowList.parse(await (await call("")).json()).map((f) => f.name)).toEqual(["dinner", "supper"]);

  expect((await call("/dinner", { method: "DELETE", headers: { "if-match": supper.version } })).status).toBe(204);
  expect((await call("/dinner")).status).toBe(404);
});

test("find goes by name before id", async () => {
  const { flows } = await makeServer();
  const old = flows.create("deploy");
  flows.change(old.id, old.version, { name: "old" });
  const now = flows.create("deploy");
  expect([flows.find("deploy").id, flows.find("old").id]).toEqual([now.id, "deploy"]);
});

test("no two flows share a name", async () => {
  const { call, create } = await makeServer();
  await create("one");
  const two = await create("two");
  expect((await call("", { method: "POST", body: { name: "one" } })).status).toBe(409);
  for (const [method, body] of [
    ["PATCH", { name: "one" }],
    ["PUT", { ...two.definition, name: "one" }],
  ] as const)
    expect((await call("/two", { method, body, headers: { "if-match": two.version } })).status).toBe(409);
});

test("bad names, ids and definitions are refused", async () => {
  const { call, create } = await makeServer();
  for (const name of ["", "Has Space", "../x", "a".repeat(65)])
    expect((await call("", { method: "POST", body: { name } })).status).toBe(400);
  expect((await call("/..%2Fsettings")).status).toBe(400);
  expect((await call("", { method: "POST", body: { name: "x", from: "../../settings" } })).status).toBe(400);
  const { definition, version } = await create("x");
  const put = (body: unknown) => call("/x", { method: "PUT", body, headers: { "if-match": version } });
  const bad = { id: "a", type: "mcp", position: at, data: {} };
  expect((await put({ ...definition, nodes: [bad] })).status).toBe(400);
  expect((await put({ ...definition, nodes: [{ ...bad, type: "prompt" }] })).status).toBe(400);
  expect((await put({ ...definition, name: "Nope!" })).status).toBe(400);
  expect((await put({ ...definition, description: "a".repeat(1024 * 1024) })).status).toBe(413);
});

test("a file that doesn't parse is left out", async () => {
  const { flows, dataDir, create } = await makeServer();
  await create("ok");
  writeFileSync(join(dataDir, "flows", "broken.json"), "{");
  expect(flows.list().map((f) => f.id)).toEqual(["ok"]);
});

test("the prompt passes outputs on, asks with AskUserQuestion and says who runs each step", async () => {
  const { call, create, roles } = await makeServer();
  roles.create({ id: "cook", name: "Cook", description: "", prompt: "You cook.", model: "sonnet" });
  const made = await create("dinner");
  await call("/dinner", { method: "PUT", body: dinner(made.definition), headers: { "if-match": made.version } });
  const { prompt } = FlowPrompt.parse(await (await call("/dinner/prompt")).json());
  expect(prompt).toContain("pass it to the steps after it");
  expect(prompt).toContain("put the output it's about into the question");
  expect(prompt).toContain("AskUserQuestion");
  expect(prompt).toContain("subagent_type `cook`");
  expect(prompt).toContain("> You cook.");
  expect(prompt).toContain("a general-purpose subagent (model `haiku`)");
  expect(prompt).toContain("> You are picky");
  expect(prompt).toContain("check -->|Save|");
  expect(prompt).toContain("Suggest dinners");
});

test("a role's step takes its model from the role, not the editor's copy", async () => {
  const { create, roles } = await makeServer();
  roles.create({ id: "cook", name: "Cook", description: "", prompt: "You cook." });
  const { definition } = await create("x");
  const data = { prompt: "p", commandFilePath: "role:cook", model: "sonnet", tools: "Read" };
  const prompt = flowPrompt(
    { ...definition, nodes: [{ id: "a", type: "subAgent", position: at, data }], connections: [] },
    roles,
  );
  expect(prompt).not.toMatch(/sonnet|\*\*Tools\*\*/);
});

test("a step's role is only ever read by a valid id, and a missing one is said so", async () => {
  const { create, roles } = await makeServer();
  const { definition } = await create("x");
  const step = (commandFilePath: string): FlowDefinition => ({
    ...definition,
    nodes: [{ id: "a", type: "subAgent", position: at, data: { prompt: "p", commandFilePath } }],
    connections: [],
  });
  expect(flowPrompt(step("role:gone"), roles)).toContain("`gone`, is missing");
  expect(flowPrompt(step("role:../../secret"), roles)).not.toContain("subagent_type");
});

test("the editor is served without a login, as one sandboxed page with everything in it", async () => {
  const { app } = await makeServer();
  const page = await app.request("/flow-editor/");
  expect(page.status).toBe(200);
  const policy = page.headers.get("content-security-policy") ?? "";
  expect(policy).toContain("sandbox allow-scripts");
  expect(policy).not.toContain("allow-same-origin");
  const html = await page.text();
  expect(html).not.toContain("\0");
  expect(html).not.toMatch(/<(script|link)[^>]*(src|href)=/);
  // Each script is allowed by its hash, parses as written, and the bridge is first.
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? "");
  expect(scripts).toHaveLength(2);
  expect(scripts[0]).toContain("acquireVsCodeApi");
  for (const script of scripts) {
    expect(policy).toContain(`'sha256-${createHash("sha256").update(script).digest("base64")}'`);
    expect(script).not.toContain("<!--");
    await transform(script, { format: "esm" });
  }

  const etag = page.headers.get("etag") ?? "";
  expect((await app.request("/flow-editor/", { headers: { "if-none-match": etag } })).status).toBe(304);
  const small = await app.request("/flow-editor/", { headers: { "accept-encoding": "gzip, br" } });
  expect(small.headers.get("content-encoding")).toBe("gzip");
  expect(gunzipSync(await small.arrayBuffer()).toString()).toBe(html);
  expect((await app.request("/flow-editor/assets/main2.js")).status).toBe(404);
}, 30_000);

test("instructions name each step by what it is or decides, and start no copies in parallel", async () => {
  const { create, dataDir } = await makeServer();
  const { definition } = await create("labels");
  const step = (id: string, type: string, data: object) => ({ id, type, name: id, position: at, data });
  const prompt = flowPrompt(
    {
      ...definition,
      nodes: [
        step("write-up", "prompt", { label: "Write the task down", prompt: "Open a doc and\nfill it" }),
        step("room", "ifElse", { evaluationTarget: "Room left", branches: [] }),
        step("review", "subAgent", { prompt: "Review it", builtInType: "explore" }),
        step("ask", "askUserQuestion", { questionText: "Ship it?", options: [] }),
      ] as FlowDefinition["nodes"],
      connections: [],
    },
    new RoleStore(join(dataDir, "agents"), dataDir),
  );
  expect(prompt).toContain("This is one of the user's workflows.");
  expect(prompt).toContain("PROMPT: Write the task down");
  expect(prompt).toContain("#### write-up(Write the task down)");
  expect(prompt).toContain("Room left");
  expect(prompt).toContain("Ship it?");
  expect(prompt).toContain("Start the `explore` agent");
  expect(prompt).not.toContain("Parallel Execution");
});

test("one step's fields change, with the same version check and validation, and the reply says which", async () => {
  const { call, create, flows } = await makeServer();
  const made = await create("dinner");
  const { version } = flows.update("dinner", made.version, dinner(made.definition));
  const patch = (step: string, body: unknown, at = version) =>
    call(`/dinner/steps/${step}`, { method: "PATCH", body, headers: { "if-match": at } });

  expect((await patch("nope", { data: {} })).status).toBe(404);
  expect((await patch("critic", { data: {} }, made.version)).status).toBe(412);
  expect((await patch("critic", { data: { prompt: null } })).status).toBe(400);
  expect((await patch("critic", { type: "end" })).status).toBe(400);
  expect(flows.get("dinner").version).toBe(version);

  const res = await patch("critic", { name: "judge", data: { prompt: "Pick two", model: null } });
  const change = FlowChange.parse(await res.json());
  expect(change).toEqual({ id: "dinner", version: change.version, changed: ["name", "data.prompt", "data.model"] });
  expect(res.headers.get("etag")).toBe(`"${change.version}"`);
  const step = flows.get("dinner").definition.nodes.find((n) => n.id === "critic");
  expect(step).toMatchObject({ name: "judge", data: { prompt: "Pick two", agentDefinition: "You are picky" } });
  expect(step?.data).not.toHaveProperty("model");
});

test("Codex is told of its own question and subagent tools, and no Claude names", async () => {
  const { create, roles } = await makeServer();
  roles.create({ id: "cook", name: "Cook", description: "", prompt: "You cook." });
  const { definition } = await create("x");
  const flow: FlowDefinition = {
    ...definition,
    nodes: [
      { id: "a", type: "subAgent", position: at, data: { prompt: "p", commandFilePath: "role:cook" } },
      { id: "b", type: "subAgent", position: at, data: { prompt: "say ask_user_question", model: "sonnet" } },
    ],
    connections: [],
  };
  const codex = flowPrompt(flow, roles, { cli: "codex", mode: "auto" });
  expect(codex).toContain("request_user_input");
  expect(codex).toContain("agent_type `cook`");
  expect(codex).toContain("> You cook.");
  expect(codex).not.toMatch(/AskUserQuestion tool|subagent_type|run_in_background|sonnet/);
  // The user's own words stay.
  expect(codex).toContain("say ask_user_question");
  expect(flowPrompt(flow, roles)).toContain("AskUserQuestion tool");
  // Codex can't hold a subagent to changing nothing, so a role that may not runs only in Ask.
  roles.create({ id: "reader", name: "Reader", description: "", prompt: "You read.", tools: ["Read"] });
  const reads: FlowDefinition = {
    ...flow,
    nodes: [{ id: "a", type: "subAgent", position: at, data: { prompt: "p", commandFilePath: "role:reader" } }],
  };
  expect(flowPrompt(reads, roles, { cli: "codex", mode: "auto" })).not.toContain("> You read.");
  expect(flowPrompt(reads, roles, { cli: "codex", mode: "default" })).toContain("> You read.");
});

test("long work leaves the chat free, except in a scheduled run or where nothing would bring the session back", async () => {
  const { create, roles } = await makeServer();
  const { definition } = await create("x");
  const claude = flowPrompt(definition, roles);
  expect(claude).toContain("run_in_background: true");
  expect(claude).toMatch(/scheduled task's run is the exception.*run_in_background: false/);
  // Codex starts no turn of its own when a subagent or command finishes.
  const codex = flowPrompt(definition, roles, { cli: "codex", mode: "auto" });
  expect(codex).toContain("wait_agent");
  expect(codex).toMatch(/scheduled task's run is the exception.*keep the turn open/);
  for (const prompt of [claude, codex]) expect(prompt).not.toContain("Never end your turn");
});
