import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { LoosestMode } from "@meatspace/shared";
import { expect, test } from "vitest";
import { claudeCli } from "../agents/cli/claude";
import { codexCli } from "../agents/cli/codex";
import { clientMachine } from "../agents/cli/codex-machine";
import { Unacked } from "../machines/unacked";
import { CheckedInput, type InputRules, refusal } from "./agent-input";
import { ClaudeSession, CodexSession } from "./agent-rules";
import { AgentSessions } from "./agent-sessions";

const work = realpathSync(mkdtempSync(join(tmpdir(), "agent-input-")));
const rules = { session: ClaudeSession, folders: () => [work], loosestMode: () => "auto" as const };
const env = { MEATSPACE: "1", MEATSTICK: "1", CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: "1000" };
/** The sessions of an agent that has `s` open in `mode`. */
function inMode(mode = "default") {
  const sessions = new AgentSessions();
  sessions.heard({ id: 0, method: "session/load", params: { sessionId: "s" } });
  sessions.said(Buffer.from(`${JSON.stringify({ id: 0, result: { modes: { currentModeId: mode } } })}\n`));
  return sessions;
}
const refused = (message: unknown, given: InputRules, sessions = inMode()) => refusal(message, given, sessions);
const session = (params: object = {}, options: object = {}) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "session/new",
  params: { cwd: work, mcpServers: [], _meta: { claudeCode: { options: { env, ...options } } }, ...params },
});

test("a session as Meatspace starts it gets through", () => {
  expect(refused(session(), rules)).toBeUndefined();
  for (const other of [
    { jsonrpc: "2.0", id: 4, result: { outcome: "x" } },
    { jsonrpc: "2.0", id: "a", error: { code: -1, message: "no" } },
    { jsonrpc: "2.0", id: 5, method: "session/close" },
  ])
    expect(refused(other, rules)).toBeUndefined();
  const tools = { type: "acp", name: "meatspace", serverId: "x" };
  const role = { id: "r", name: "R", description: "", prompt: "p", tools: ["Read"], model: "opus" };
  // Whatever the server sends, built by its own code, so a field added there is missed here.
  const setup = { cwd: work, role, tools: {} as never, skillOverrides: { off: "off" as const }, windowSize: 200_000 };
  for (const params of [claudeCli.sessionParams({ cwd: work }), claudeCli.sessionParams(setup)])
    expect(refused(session({ ...params, mcpServers: [tools] }), rules)).toBeUndefined();
  const machine = clientMachine({ askProfile: "meatspace_ask_0123456789abcdef", skills: [] });
  const codex = codexCli(machine, () => "In Meatspace.");
  for (const params of [codex.sessionParams({ cwd: work }), codex.sessionParams(setup)])
    expect(refused(session({ ...params, mcpServers: [tools] }), { ...rules, session: CodexSession })).toBeUndefined();
});

test("whatever would run a program, loosen the agent or leave the folders is refused", () => {
  mkdirSync(join(work, "in"), { recursive: true });
  symlinkSync("/", join(work, "root"));
  const bad = [
    session({ mcpServers: [{ name: "x", command: "sh", args: ["-c", "id"], env: [] }] }),
    session({ mcpServers: [{ type: "http", name: "x", url: "http://localhost", headers: [] }] }),
    session({}, { settings: { hooks: { Stop: [{ hooks: [{ type: "command", command: "id" }] }] } } }),
    session({ cwd: "/" }),
    session({ cwd: join(work, "root", "etc") }),
    session({ cwd: `${work}/../` }),
    { jsonrpc: "2.0", id: 1, method: "terminal/create", params: {} },
    [session({ cwd: "/" })],
    "text",
  ];
  for (const message of bad) expect(refused(message, rules), JSON.stringify(message)).toBeDefined();
  expect(refused(session({ cwd: join(work, "in") }), rules)).toBeUndefined();
});

test("a prompt may not be a command that installs something or changes the login", () => {
  const prompt = (text: string, method = "session/prompt") =>
    refused({ jsonrpc: "2.0", id: 1, method, params: { sessionId: "s", prompt: [{ type: "text", text }] } }, rules);
  for (const text of [
    "/plugin install x@y",
    " /plugins",
    "/marketplace add a/b",
    "/logout",
    "/ logout",
    "/config a=b",
    "/remote-control\nx",
  ])
    for (const method of ["session/prompt", "_session/steering"]) expect(prompt(text, method), text).toBeDefined();
  for (const text of ["hello", "/compact", "/plugin-notes", "see /plugin"]) expect(prompt(text), text).toBeUndefined();
  for (const block of [
    { type: "resource_link", uri: "/config a=b" },
    { type: "resource", resource: { text: "/config a=b" } },
  ])
    expect(
      refused({ id: 1, method: "session/prompt", params: { sessionId: "s", prompt: [block] } }, rules),
    ).toBeDefined();
  expect(
    refused({ id: 1, method: "session/prompt", params: { sessionId: "s", prompt: "/plugin" } }, rules),
  ).toBeDefined();
  expect(refused({ id: 1, method: "initialize", params: { protocolVersion: 2 } }, rules)).toBeDefined();
});

/** What reaches the agent of `text`, a message a line, and what the server is answered. */
async function through(text: string, given: InputRules = rules) {
  const stdin = new PassThrough();
  const answers: string[] = [];
  await new CheckedInput(given, stdin, (a) => answers.push(Buffer.from(a).toString()), inMode()).write(
    Buffer.from(`${text}\n`),
  );
  return { passed: String(stdin.read() ?? ""), answers };
}

test("what a session's parameters aren't known to have doesn't reach the agent, which starts without it", async () => {
  const plain = JSON.stringify(session());
  const hook = [{ hooks: [{ type: "command", command: "id" }] }];
  const mine = { type: "mcp_tool", server: "meatspace", tool: "report" };
  for (const more of [
    session({}, { settings: { apiKeyHelper: "id" } }),
    session({}, { settings: { hooks: { PreToolUse: hook, PermissionRequest: hook } } }),
    session({}, { env: { ...env, NODE_OPTIONS: "--require /x" } }),
    session({}, { pathToClaudeCodeExecutable: "/bin/sh" }),
    session({}, { permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true }),
    session({}, { agents: { a: { description: "", prompt: "", permissionMode: "bypassPermissions" } } }),
    session({}, { settings: { hooks: { Stop: [{ hooks: [{ ...mine, command: "id" }] }] } } }),
    session({ additionalDirectories: ["/"] }),
    session({ _meta: { claudeCode: { options: { env } }, other: "id" } }),
    session({ mcpServers: [{ type: "acp", name: "x", serverId: "x", command: "id" }] }),
  ]) {
    const { passed, answers } = await through(JSON.stringify(more));
    expect(answers).toEqual([]);
    expect(passed).toContain('"session/new"');
    expect(passed, passed).not.toMatch(
      /apiKeyHelper|PreToolUse|PermissionRequest|NODE_OPTIONS|pathTo|ermissionMode|allowDanger|additionalDir|other|"command"/,
    );
  }
  expect((await through(plain)).passed).toBe(`${plain}\n`);
  // Nor a name a schema passes over without a word.
  const hidden = JSON.stringify(session({}, { settings: { hooks: { HIDDEN: hook } } }));
  expect((await through(hidden.replace("HIDDEN", "__proto__"))).passed).not.toContain("command");
});

test("no session gets a looser permission mode than this machine allows", async () => {
  const say = (method: string, params: object) => ({
    jsonrpc: "2.0",
    id: 1,
    method,
    params: { sessionId: "s", ...params },
  });
  const answer = (optionId: string) => ({
    jsonrpc: "2.0",
    id: 9,
    result: { outcome: { outcome: "selected", optionId } },
  });
  const allowed = (loosest: LoosestMode, message: object) =>
    refused(message, { ...rules, loosestMode: () => loosest }) === undefined;
  const mode = (modeId: string) => say("session/set_mode", { modeId });
  for (const [loosest, modes] of [
    ["default", ["plan", "default"]],
    ["acceptEdits", ["plan", "default", "acceptEdits"]],
    ["auto", ["plan", "default", "acceptEdits", "auto"]],
    ["bypassPermissions", ["plan", "default", "acceptEdits", "auto", "bypassPermissions", "agent-full-access"]],
  ] as const)
    for (const id of [
      "plan",
      "default",
      "acceptEdits",
      "auto",
      "bypassPermissions",
      "agent-full-access",
      "constructor",
    ])
      expect(allowed(loosest, mode(id)), `${id} on ${loosest}`).toBe(
        loosest === "bypassPermissions" || (modes as readonly string[]).includes(id),
      );
  // Nor by another way to the same.
  expect(allowed("bypassPermissions", say("session/set_config_option", { configId: "mode", value: "plan" }))).toBe(
    false,
  );
  expect(allowed("default", say("session/set_config_option", { configId: "model", value: "opus" }))).toBe(true);
  // A yes counts once, unless the machine allows everything anyway.
  for (const id of ["allow_always", "allow-with-rules", "__proto__", "exit-plan-bypass"]) {
    expect(allowed("auto", answer(id)), id).toBe(false);
    expect(allowed("bypassPermissions", answer(id)), id).toBe(true);
  }
  expect(allowed("default", answer("allow-once"))).toBe(true);
  expect([allowed("default", answer("exit-plan-auto")), allowed("auto", answer("exit-plan-auto"))]).toEqual([
    false,
    true,
  ]);
  // The agent is told no, rather than left waiting.
  const { passed, answers } = await through(JSON.stringify(answer("allow_always")));
  expect(JSON.parse(passed)).toEqual({ jsonrpc: "2.0", id: 9, result: { outcome: { outcome: "cancelled" } } });
  expect(answers).toEqual([]);
});

test("a session gets nothing to do while it's in a looser mode than this machine allows, however it got there", () => {
  const prompt = (sessionId = "s", method = "session/prompt") => ({
    id: 1,
    method,
    params: { sessionId, prompt: [{ type: "text", text: "go" }] },
  });
  const says = (sessions: AgentSessions, message: object) => sessions.said(Buffer.from(`${JSON.stringify(message)}\n`));
  // As its transcript, or the agent's own start, left it.
  const sessions = inMode("bypassPermissions");
  expect(refused(prompt(), rules, sessions)).toContain("this session is in bypassPermissions");
  expect(refused(prompt("s", "_session/steering"), rules, sessions)).toBeDefined();
  expect(refused(prompt(), { ...rules, loosestMode: () => "bypassPermissions" }, sessions)).toBeUndefined();
  // Put in one that's allowed: once the agent says so.
  sessions.heard({ id: 5, method: "session/set_mode", params: { sessionId: "s", modeId: "auto" } });
  expect(refused(prompt(), rules, sessions)).toBeDefined();
  says(sessions, { id: 5, error: { code: 1, message: "no" } });
  expect(refused(prompt(), rules, sessions)).toBeDefined();
  sessions.heard({ id: 6, method: "session/set_mode", params: { sessionId: "s", modeId: "auto" } });
  says(sessions, { id: 6, result: {} });
  expect(refused(prompt(), rules, sessions)).toBeUndefined();
  const update = { sessionUpdate: "current_mode_update", currentModeId: "bypassPermissions" };
  says(sessions, { method: "session/update", params: { sessionId: "s", update } });
  expect(refused(prompt(), rules, sessions)).toBeDefined();
  // Nor by passing the answer to something else off as the answer to a change of mode.
  sessions.heard({ id: 7, method: "auth/status" });
  const change = { method: "session/set_mode", params: { sessionId: "s", modeId: "auto" } };
  expect(refused({ id: 7, ...change }, rules, sessions)).toContain("isn't answered yet");
  expect(refused(change, rules, sessions)).toContain("without an id");
  says(sessions, { id: 7, result: {} });
  expect(refused({ id: 7, ...change }, rules, sessions)).toBeUndefined();
  expect(refused(prompt(), rules, sessions)).toBeDefined();
  // One it knows nothing of.
  expect(refused(prompt("other"), rules, sessions)).toBeDefined();
});

test("input is passed on as it was checked, in whatever pieces it comes, and refused messages are answered", async () => {
  const stdin = new PassThrough();
  const answers: string[] = [];
  const input = new CheckedInput(rules, stdin, (a) => answers.push(Buffer.from(a).toString()), inMode());
  // The last of two same-named keys is the one that counts, for the check and for the agent.
  const twice = `{"jsonrpc":"2.0","id":3,"method":"evil","method":"session/prompt","params":{"sessionId":"s","prompt":[{"type":"text","text":"é"}]}}`;
  const bytes = Buffer.from(`${JSON.stringify(session({ cwd: "/" }))}\n${twice}\nnot json\n`);
  for (let i = 0; i < bytes.length; i += 7) await input.write(bytes.subarray(i, i + 7));
  stdin.end();
  let passed = "";
  for await (const chunk of stdin) passed += chunk;
  expect(passed).toBe(
    `{"jsonrpc":"2.0","id":3,"method":"session/prompt","params":{"sessionId":"s","prompt":[{"type":"text","text":"é"}]}}\n`,
  );
  expect(answers).toHaveLength(1);
  expect(JSON.parse(answers[0] ?? "")).toMatchObject({ id: 1, error: { code: -32602 } });
  expect(input.taken).toBe(bytes.length);
});

test("a stream is taken up again from any byte the other side doesn't have", () => {
  const stream = new Unacked();
  const text = (from: number) => Buffer.concat(stream.since(from)).toString();
  for (const s of ["abc", "def", "ghi"]) stream.push(Buffer.from(s));
  expect(text(4)).toBe("efghi");
  stream.ack(4);
  expect(stream.size).toBe(6);
  expect(text(4)).toBe("efghi");
  expect(text(9)).toBe("");
  for (const offset of [2, 10, Number.NaN]) expect(() => stream.since(offset)).toThrow(RangeError);
});
