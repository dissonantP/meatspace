import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { expect, test } from "vitest";
import { guardConfig, syncAgents } from "./codex-agents";
import { codexHome, refuseHomeInReach } from "./codex-home";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "codex-agents-"));
  const claudeDir = join(dir, "claude");
  mkdirSync(join(claudeDir, "agents"), { recursive: true });
  const agent = (id: string, more: string) =>
    writeFileSync(join(claudeDir, "agents", `${id}.md`), `---\nname: ${id}\n${more}---\nYou are ${id}.\n`);
  agent("reviewer", "description: Reviews.\ntools: Read, Grep, Glob, Bash\n");
  agent("builder", "");
  agent("searcher", "tools: Bash, WebSearch\n");
  agent("no-rm", "disallowedTools: Bash(rm:*)\n");
  agent("notes", "tools: Read, Edit, mcp__meatspace__report, mcp__kb\n");
  agent("reader", "tools: Read, Grep\n");
  agent("planner", "permissionMode: plan\n");
  agent("no-edits", "disallowedTools: Edit, Write\n");
  const home = codexHome({ dir: join(dir, "home"), claudeDir, attachments: dir }, { CODEX_HOME: dir });
  return { dir, claudeDir, home };
}

test("Claude's agents become Codex's, but those that may not change anything", () => {
  const { claudeDir, home } = setup();
  const told = syncAgents(claudeDir, home);
  expect(readdirSync(join(home, "agents")).sort()).toEqual([
    "builder.toml",
    "no-edits.toml",
    "notes.toml",
    "reviewer.toml",
    "searcher.toml",
  ]);
  const reviewer = readFileSync(join(home, "agents", "reviewer.toml"), "utf8");
  expect(reviewer).toContain('developer_instructions = "You are reviewer."');
  expect(reviewer).toContain("request_permissions_tool = false");
  expect(readFileSync(join(home, "agents", "notes.toml"), "utf8")).toContain("shell_tool = false");
  expect(told).toContain("can't be held to: no-rm, planner, reader.");
});

test("a second sync leaves what hasn't changed alone, and drops an agent that went", () => {
  const { claudeDir, home } = setup();
  syncAgents(claudeDir, home);
  const file = (name: string) => statSync(join(home, name)).ino;
  const before = [file("agent-limits.json"), file("agents/reviewer.toml")];
  // Another start of the server keeps what running sessions are held to.
  guardConfig(home);
  syncAgents(claudeDir, home);
  expect([file("agent-limits.json"), file("agents/reviewer.toml")]).toEqual(before);
  rmSync(join(claudeDir, "agents", "builder.md"));
  syncAgents(claudeDir, home);
  expect(readdirSync(join(home, "agents"))).not.toContain("builder.toml");
  expect(readdirSync(home).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

test("the hook refuses a subagent the edits and tools its Claude agent hasn't got", () => {
  const { claudeDir, home } = setup();
  syncAgents(claudeDir, home);
  const refused = (agent_type: string | undefined, tool_name: string) =>
    spawnSync(process.execPath, [join(home, "agent-guard.mjs")], { input: JSON.stringify({ agent_type, tool_name }) })
      .status === 2;
  expect(refused("reviewer", "apply_patch")).toBe(true);
  expect(refused("reviewer", "mcp__meatspace__report")).toBe(true);
  expect(refused("notes", "apply_patch")).toBe(false);
  expect(refused("notes", "mcp__meatspace__report")).toBe(false);
  expect(refused("notes", "mcp__meatspace__app_api")).toBe(true);
  expect(refused("notes", "mcp__kb__search")).toBe(false);
  expect(refused("builder", "apply_patch")).toBe(false);
  expect(refused(undefined, "apply_patch")).toBe(false);
  expect(refused("no-edits", "apply_patch")).toBe(true);
  expect(refused("no-edits", "mcp__kb__search")).toBe(false);
  // A limited agent can't start or task one that isn't, by any of Codex's names for it.
  for (const tool of ["spawn_agent", "collaborationspawn_agent", "collaborationfollowup_task", "webrun"])
    expect(refused("reviewer", tool)).toBe(true);
  expect(refused("reviewer", "Bash")).toBe(false);
  expect(refused("searcher", "webrun")).toBe(false);
  expect(refused("no-edits", "webrun")).toBe(false);
  expect(refused("notes", "Bash")).toBe(true);
  expect(refused("builder", "collaborationspawn_agent")).toBe(false);
  // Codex's own types are held to nothing; one that isn't listed gets no tool at all.
  for (const type of ["default", "explorer", "worker"]) expect(refused(type, "apply_patch")).toBe(false);
  for (const tool of ["Bash", "update_plan", "apply_patch"]) expect(refused("gone", tool)).toBe(true);
});

/** A model that answers each request with the next call of the agent asking, then "done". */
async function fakeModel(script: Record<"parent" | "child", object[]>) {
  const requests: { model: string; input: { type?: string; role?: string; output?: unknown }[] }[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") return response.writeHead(404).end();
    const body = JSON.parse(await text(request));
    requests.push(body);
    // A subagent is told its role by the developer, where its parent only names it.
    const told = body.input.filter((item: { role?: string }) => item.role === "developer");
    const item = script[JSON.stringify(told).includes("You are reviewer.") ? "child" : "parent"].shift() ?? {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "done" }],
    };
    const id = `r${requests.length}`;
    const events = [
      { type: "response.created", response: { id } },
      { type: "response.output_item.done", item: { call_id: id, ...item } },
      {
        type: "response.completed",
        response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
      },
    ];
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { server, requests, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

// Codex skips a hook it doesn't trust without a word: this is what notices a Codex that no longer holds a limited agent.
test("the bundled Codex refuses a limited agent an edit", { timeout: 60_000 }, async () => {
  const { dir, claudeDir, home } = setup();
  syncAgents(claudeDir, home);
  const spawnReviewer = { task_name: "review", message: "go", agent_type: "reviewer", fork_turns: "none" };
  const patch = "*** Begin Patch\n*** Add File: made.txt\n+made\n*** End Patch";
  const call = (name: string, args: object) => ({
    type: "function_call",
    namespace: "collaboration",
    name,
    arguments: JSON.stringify(args),
  });
  const { server, requests, url } = await fakeModel({
    parent: [call("spawn_agent", spawnReviewer), call("wait_agent", {})],
    child: [
      { type: "custom_tool_call", name: "exec", input: `text(await tools.apply_patch(${JSON.stringify(patch)}))` },
    ],
  });
  const pkg = createRequire(import.meta.url).resolve("@openai/codex/package.json");
  const provider = `model_providers.fake={name="fake",base_url="${url}",wire_api="responses"}`;
  const args = ["exec", "--skip-git-repo-check", "-m", "gpt-6.1-sol", "-c", "approval_policy=never"];
  const child = spawn(
    process.execPath,
    [join(dirname(pkg), "bin", "codex.js"), ...args, "-c", "model_provider=fake", "-c", provider, "go"],
    { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, CODEX_HOME: home }, stdio: "ignore", timeout: 50_000 },
  );
  try {
    await once(child, "exit");
    // The role can be asked for at all.
    expect(JSON.stringify(requests[0])).toContain("agent_type");
    const outputs = requests.flatMap((r) => r.input.filter((item) => item.type === "custom_tool_call_output"));
    expect(JSON.stringify(outputs)).toContain("The reviewer agent doesn't have apply_patch");
    expect(existsSync(join(dir, "made.txt"))).toBe(false);
  } finally {
    child.kill();
    server.close();
  }
});

test("a session is refused a folder that holds Codex's folder, or is in it", () => {
  const { dir, home } = setup();
  const outside = mkdtempSync(join(tmpdir(), "codex-agents-cwd-"));
  for (const cwd of [dir, home, join(home, "agents")]) {
    mkdirSync(cwd, { recursive: true });
    expect(() => refuseHomeInReach(home, cwd)).toThrow("holds Meatspace's Codex folder");
  }
  expect(() => refuseHomeInReach(home, outside)).not.toThrow();
});
