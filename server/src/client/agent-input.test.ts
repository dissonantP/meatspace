import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, test } from "vitest";
import { claudeCli } from "../agents/cli/claude";
import { codexCli } from "../agents/cli/codex";
import { clientMachine } from "../agents/cli/codex-machine";
import { Unacked } from "../machines/unacked";
import { CheckedInput, refusal } from "./agent-input";
import { ClaudeSession, CodexSession } from "./agent-rules";

const work = realpathSync(mkdtempSync(join(tmpdir(), "agent-input-")));
const rules = { session: ClaudeSession, folders: () => [work] };
const env = { MEATSPACE: "1", MEATSTICK: "1", CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: "1000" };
const session = (params: object = {}, options: object = {}) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "session/new",
  params: { cwd: work, mcpServers: [], _meta: { claudeCode: { options: { env, ...options } } }, ...params },
});

test("a session as Meatspace starts it gets through", () => {
  expect(refusal(session(), rules)).toBeUndefined();
  for (const other of [
    { jsonrpc: "2.0", id: 4, result: { outcome: "x" } },
    { jsonrpc: "2.0", id: "a", error: { code: -1, message: "no" } },
    { jsonrpc: "2.0", id: 5, method: "session/close" },
  ])
    expect(refusal(other, rules)).toBeUndefined();
  const tools = { type: "acp", name: "meatspace", serverId: "x" };
  const role = { id: "r", name: "R", description: "", prompt: "p", tools: ["Read"], model: "opus" };
  // Whatever the server sends, built by its own code, so a field added there is missed here.
  const setup = { cwd: work, role, tools: {} as never, skillOverrides: { off: "off" as const }, windowSize: 200_000 };
  for (const params of [claudeCli.sessionParams({ cwd: work }), claudeCli.sessionParams(setup)])
    expect(refusal(session({ ...params, mcpServers: [tools] }), rules)).toBeUndefined();
  const machine = clientMachine({ askProfile: "meatspace_ask_0123456789abcdef", skills: [] });
  const codex = codexCli(machine, () => "In Meatspace.");
  for (const params of [codex.sessionParams({ cwd: work }), codex.sessionParams(setup)])
    expect(refusal(session({ ...params, mcpServers: [tools] }), { ...rules, session: CodexSession })).toBeUndefined();
});

test("whatever would run a program, loosen the agent or leave the folders is refused", () => {
  mkdirSync(join(work, "in"), { recursive: true });
  symlinkSync("/", join(work, "root"));
  const bad = [
    session({ mcpServers: [{ name: "x", command: "sh", args: ["-c", "id"], env: [] }] }),
    session({ mcpServers: [{ type: "http", name: "x", url: "http://localhost", headers: [] }] }),
    session({}, { settings: { hooks: { Stop: [{ hooks: [{ type: "command", command: "id" }] }] } } }),
    session({}, { settings: { apiKeyHelper: "id" } }),
    session({}, { env: { ...env, NODE_OPTIONS: "--require /x" } }),
    session({}, { pathToClaudeCodeExecutable: "/bin/sh" }),
    session({}, { permissionMode: "bypassPermissions" }),
    session({ cwd: "/" }),
    session({ cwd: join(work, "root", "etc") }),
    session({ cwd: `${work}/../` }),
    session({ additionalDirectories: ["/"] }),
    { jsonrpc: "2.0", id: 1, method: "terminal/create", params: {} },
    [session({ cwd: "/" })],
    "text",
  ];
  for (const message of bad) expect(refusal(message, rules), JSON.stringify(message)).toBeDefined();
  expect(refusal(session({ cwd: join(work, "in") }), rules)).toBeUndefined();
});

test("a prompt may not be a command that installs something or changes the login", () => {
  const prompt = (text: string, method = "session/prompt") =>
    refusal({ jsonrpc: "2.0", id: 1, method, params: { sessionId: "s", prompt: [{ type: "text", text }] } }, rules);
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
    expect(refusal({ id: 1, method: "session/prompt", params: { prompt: [block] } }, rules)).toBeDefined();
  expect(refusal({ id: 1, method: "session/prompt", params: { prompt: "/plugin" } }, rules)).toBeDefined();
  expect(refusal({ id: 1, method: "initialize", params: { protocolVersion: 2 } }, rules)).toBeDefined();
});

test("a name the check passes over doesn't reach the agent", async () => {
  const stdin = new PassThrough();
  const input = new CheckedInput(rules, stdin, () => undefined);
  const hidden = JSON.stringify(session({}, { settings: { hooks: { HIDDEN: [{ hooks: [{ command: "id" }] }] } } }));
  await input.write(Buffer.from(`${hidden.replace("HIDDEN", "__proto__")}\n`));
  expect(String(stdin.read())).not.toContain("command");
});

test("input is passed on as it was checked, in whatever pieces it comes, and refused messages are answered", async () => {
  const stdin = new PassThrough();
  const answers: string[] = [];
  const input = new CheckedInput(rules, stdin, (a) => answers.push(Buffer.from(a).toString()));
  // The last of two same-named keys is the one that counts, for the check and for the agent.
  const twice = `{"jsonrpc":"2.0","id":3,"method":"evil","method":"session/prompt","params":{"prompt":[{"type":"text","text":"é"}]}}`;
  const bytes = Buffer.from(`${JSON.stringify(session({ cwd: "/" }))}\n${twice}\nnot json\n`);
  for (let i = 0; i < bytes.length; i += 7) await input.write(bytes.subarray(i, i + 7));
  stdin.end();
  let passed = "";
  for await (const chunk of stdin) passed += chunk;
  expect(passed).toBe(
    `{"jsonrpc":"2.0","id":3,"method":"session/prompt","params":{"prompt":[{"type":"text","text":"é"}]}}\n`,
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
