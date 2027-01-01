import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { guardConfig } from "./cli/codex-agents";
import { HeldTurns, hooksOff } from "./held";
import { Registry, type SessionRecord } from "./registry";

const record = (id: string, more: Partial<SessionRecord> = {}): SessionRecord => ({
  id,
  cwd: "/w",
  title: "t",
  createdAt: new Date().toISOString(),
  ...more,
});

function setup(stored: SessionRecord[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-held-"));
  writeFileSync(join(dir, "sessions.json"), JSON.stringify(stored));
  const registry = new Registry(dir);
  const turns = new HeldTurns({ dataDir: dir, registry, claudeDir: join(dir, "claude"), codexHome: join(dir, "cx") });
  return { dir, registry, turns };
}

/** The exit code of a hook's script for one call: 2 refuses it. */
const run = (args: string[], call: object) =>
  spawnSync(process.execPath, args, { input: JSON.stringify(call), encoding: "utf8" }).status;

test("a held session's hook refuses all but answering the sender", () => {
  const { registry, turns } = setup([record("s", { guard: "k" })]);
  const { args } = turns.guard("local", registry.get("s"))?.hook ?? { args: [] };
  const call = (tool_name: string, tool_input: object = {}) => run(args, { tool_name, tool_input });
  expect(call("Bash", { command: "true" })).toBe(0);

  turns.hold("s", { to: ["reply:abc"] }, "2027-01-01T08:00:00.000Z");
  for (const tool of ["Bash", "Read", "Write", "Task", "Skill", "AskUserQuestion", "mcp__other__do"])
    expect(call(tool), tool).toBe(2);
  for (const tool of ["app_api", "list_spaces", "start_worker", "report"])
    expect(call(`mcp__meatspace__${tool}`), tool).toBe(2);
  expect(call("ToolSearch")).toBe(0);
  expect(call("mcp__meatspace__message_agent", { spaceId: "reply:abc", text: "x" })).toBe(0);
  expect(call("mcp__meatspace__message_agent", { spaceId: "reply:abc", text: "x", steer: true })).toBe(2);
  expect(call("mcp__meatspace__message_agent", { spaceId: "elsewhere", text: "x" })).toBe(2);

  turns.turnEnded("s", "2027-01-01T10:00:00.000Z");
  expect(turns.release("s", "2027-01-01T09:00:00.000Z")).toBe(false);
  expect(call("Bash")).toBe(2);
  turns.release("s", "2027-01-01T11:00:00.000Z");
  expect(turns.of("s")).toBeUndefined();
  expect(call("Bash")).toBe(0);
});

test("Codex's hook refuses a held session, and any subagent while one is held", () => {
  const { dir, turns } = setup([record("s", { cli: "codex" })]);
  const home = join(dir, "cx");
  mkdirSync(home);
  writeFileSync(join(home, "config.toml"), "");
  guardConfig(home);
  const call = (session_id: string, more: object = {}) =>
    run([join(home, "agent-guard.mjs")], { session_id, tool_name: "Bash", tool_input: {}, ...more });
  expect(call("s")).toBe(0);
  turns.hold("s", { to: [] }, "2027-01-01T08:00:00.000Z");
  expect(call("s")).toBe(2);
  expect(call("other")).toBe(0);
  expect(call("other", { agent_type: "default" })).toBe(2);
});

test("a session an older version held in Ask stays held, with its own mode", () => {
  const { dir, registry, turns } = setup([{ ...record("s"), mode: "default", modeBefore: "auto" }]);
  expect(registry.get("s")).toMatchObject({ mode: "auto", held: { inAsk: true } });
  expect(turns.canHold("s", { host: "local", cwd: dir, background: false })).toBe(false);
});

test("only a session with a hook that runs can be held", () => {
  const { dir, turns } = setup([record("s", { guard: "k" }), record("x", { cli: "codex" })]);
  const here = { host: "local", cwd: dir, background: false };
  expect(turns.canHold("s", here)).toBe(true);
  expect(turns.canHold("s", { ...here, host: "box" })).toBe(false);
  // Codex can type into a terminal it left running without its hook.
  expect(turns.canHold("x", { ...here, background: true })).toBe(false);
  mkdirSync(join(dir, ".claude"));
  writeFileSync(join(dir, ".claude/settings.local.json"), '{"disableAllHooks":true}');
  expect(hooksOff(join(dir, "claude"), dir)).toBe(true);
  expect(turns.canHold("s", here)).toBe(false);
});
