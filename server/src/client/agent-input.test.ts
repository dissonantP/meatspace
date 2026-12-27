import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoosestMode } from "@meatspace/shared";
import { expect, test } from "vitest";
import { claudeCli } from "../agents/cli/claude";
import { codexCli } from "../agents/cli/codex";
import { clientMachine } from "../agents/cli/codex-machine";
import { allowsAnswer } from "../agents/cli/loosest";
import { modeRefused, ownCommandIn, sessionParams } from "./agent-input";
import { ClaudeSession, CodexSession } from "./agent-rules";

const work = realpathSync(mkdtempSync(join(tmpdir(), "agent-input-")));
const rules = { session: ClaudeSession, folders: () => [work], loosestMode: () => "auto" as const };
const env = { MEATSPACE: "1", MEATSTICK: "1", CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: "1000" };
/** What it's asked to start a session with, as it comes: as JSON. */
const session = (params: object = {}, options: object = {}) =>
  JSON.parse(
    JSON.stringify({ cwd: work, mcpServers: [], _meta: { claudeCode: { options: { env, ...options } } }, ...params }),
  );

test("a session as Meatspace starts it gets through", () => {
  const plain = session();
  expect(sessionParams(plain, rules)).toEqual(plain);
  const tools = { type: "acp", name: "meatspace", serverId: "x" };
  const role = { id: "r", name: "R", description: "", prompt: "p", tools: ["Read"], model: "opus" };
  // Whatever the server sends, built by its own code, so a field added there is missed here.
  const setup = { cwd: work, role, tools: {} as never, skillOverrides: { off: "off" as const }, windowSize: 200_000 };
  for (const params of [claudeCli.sessionParams({ cwd: work }), claudeCli.sessionParams(setup)])
    sessionParams(session({ ...params, mcpServers: [tools] }), rules);
  const machine = clientMachine({ askProfile: "meatspace_ask_0123456789abcdef", skills: [] });
  const codex = codexCli(machine, () => "In Meatspace.");
  for (const params of [codex.sessionParams({ cwd: work }), codex.sessionParams(setup)])
    sessionParams(session({ ...params, mcpServers: [tools] }), { ...rules, session: CodexSession });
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
    [session({ cwd: "/" })],
    "text",
  ];
  for (const params of bad) expect(() => sessionParams(params, rules), JSON.stringify(params)).toThrow();
  expect(() => sessionParams(session({ cwd: join(work, "in") }), rules)).not.toThrow();
});

test("a session that can't be set up here says why", () => {
  const prepare = () => {
    throw new Error("the disk is full");
  };
  expect(() => sessionParams(session(), { ...rules, prepare })).toThrow(
    "couldn't set the session up: the disk is full",
  );
});

test("a prompt may not be a command that installs something or changes the login", () => {
  const own = (text: string) => ownCommandIn([{ text: "hello" }, { text }]);
  for (const text of [
    "/plugin install x@y",
    " /plugins",
    "/marketplace add a/b",
    "/logout",
    "/ logout",
    "/config a=b",
    "/remote-control\nx",
  ])
    expect(own(text), text).toBeDefined();
  for (const text of ["hello", "/compact", "/plugin-notes", "see /plugin"]) expect(own(text), text).toBeUndefined();
  for (const block of [{ uri: "/config a=b" }, { resource: { text: "/config a=b" } }])
    expect(ownCommandIn([block])).toBeDefined();
});

test("what a session's parameters aren't known to have doesn't reach the agent, which starts without it", () => {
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
  ])
    expect(JSON.stringify(sessionParams(more, rules))).not.toMatch(
      /apiKeyHelper|PreToolUse|PermissionRequest|NODE_OPTIONS|pathTo|ermissionMode|allowDanger|additionalDir|other|"command"/,
    );
  // Nor a name a schema passes over without a word.
  const hidden = JSON.stringify(session({}, { settings: { hooks: { HIDDEN: hook } } })).replace("HIDDEN", "__proto__");
  expect(JSON.stringify(sessionParams(JSON.parse(hidden), rules))).not.toContain("command");
});

test("no session gets a looser permission mode than this machine allows", () => {
  for (const [loosest, modes] of [
    ["default", ["plan", "default"]],
    ["acceptEdits", ["plan", "default", "acceptEdits"]],
    ["auto", ["plan", "default", "acceptEdits", "auto"]],
    ["bypassPermissions", ["plan", "default", "acceptEdits", "auto", "bypassPermissions", "agent-full-access"]],
  ] as const satisfies [LoosestMode, string[]][])
    for (const id of [
      "plan",
      "default",
      "acceptEdits",
      "auto",
      "bypassPermissions",
      "agent-full-access",
      "constructor",
    ])
      expect(modeRefused(loosest, id) === undefined, `${id} on ${loosest}`).toBe(
        loosest === "bypassPermissions" || (modes as readonly string[]).includes(id),
      );
  // A yes counts once, unless the machine allows everything anyway.
  for (const id of ["allow_always", "allow-with-rules", "__proto__", "exit-plan-bypass"]) {
    expect(allowsAnswer("auto", id), id).toBe(false);
    expect(allowsAnswer("bypassPermissions", id), id).toBe(true);
  }
  expect(allowsAnswer("default", "allow-once")).toBe(true);
  expect([allowsAnswer("default", "exit-plan-auto"), allowsAnswer("auto", "exit-plan-auto")]).toEqual([false, true]);
});
