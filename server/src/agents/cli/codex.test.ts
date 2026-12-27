import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import { expect, test } from "vitest";
import { TOOL_LIMIT_MS } from "../../agent-api/time-limit";
import { InstructionsStore } from "../../instructions/store";
import { CONTEXT_MARK } from "./cli";
import { codexCli, codexEnv } from "./codex";
import { ASK_PROFILE, codexHome } from "./codex-home";
import { clientMachine, codexInfo, thisMachine } from "./codex-machine";
import { linkSkills } from "./codex-skills";

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-codex-"));
  const claudeDir = join(dir, "claude");
  for (const name of ["kept", "off"]) {
    mkdirSync(join(claudeDir, "skills", name), { recursive: true });
    writeFileSync(join(claudeDir, "skills", name, "SKILL.md"), `---\nname: ${name}\n---\n`);
  }
  writeFileSync(join(claudeDir, "CLAUDE.md"), "the user's rules");
  const home = join(dir, "home");
  mkdirSync(home);
  writeFileSync(join(home, "config.toml"), "");
  const cli = codexCli(thisMachine({ claudeDir, home, dir: join(dir, "codex") }), () => "In Meatspace.");
  return { dir, claudeDir, cli };
};

const offered = {
  currentModeId: `permission-profile:${ASK_PROFILE}`,
  availableModes: [
    `permission-profile:${ASK_PROFILE}`,
    "read-only",
    "workspace-write",
    "agent",
    "agent-full-access",
  ].map((id) => ({ id, name: id })),
};

test("no key or endpoint in the environment reaches Codex, and it starts in the strictest mode", () => {
  const env = codexEnv(
    { OPENAI_API_KEY: "k", CODEX_API_KEY: "k", OPENAI_BASE_URL: "u", CODEX_HOME: "/theirs", PATH: "/bin" },
    "/ours",
  );
  expect(Object.keys(env)).not.toEqual(expect.arrayContaining(["OPENAI_API_KEY"]));
  expect(env.CODEX_API_KEY ?? env.OPENAI_BASE_URL).toBeUndefined();
  expect(env).toMatchObject({ PATH: "/bin", MEATSPACE: "1", CODEX_HOME: "/ours" });
});

test("Codex is told only how long to wait for our tools, and longer than the server lets one take", () => {
  const config = JSON.parse(codexEnv({}, "/ours").CODEX_CONFIG ?? "");
  // Only the limit: with an address or a command the adapter would leave our tools out.
  expect(config.mcp_servers).toEqual({ meatspace: { tool_timeout_sec: 86_400 } });
  expect(86_400_000).toBeGreaterThan(TOOL_LIMIT_MS);
});

test("Codex's modes go by Claude's ids, and Workspace access, which runs commands unasked, isn't one", () => {
  const { cli } = setup();
  const modes = cli.modes(offered, undefined);
  expect(modes?.currentModeId).toBe("default");
  expect(modes?.availableModes.map((m) => m.id)).toEqual(["default", "auto", "bypassPermissions"]);
  expect(modes?.availableModes.map((m) => cli.agentModeId(m.id))).toEqual([
    `permission-profile:${ASK_PROFILE}`,
    "agent",
    "agent-full-access",
  ]);
});

test("a role with a tool list only asks before changes", () => {
  const { cli } = setup();
  const role = { id: "r", name: "R", description: "", prompt: "p", tools: ["Read", "Bash"] };
  expect(cli.modes(offered, role)?.availableModes.map((m) => m.id)).toEqual(["default"]);
});

test("a session gets the instructions, the role and the skills that aren't off, and no attachment folder", () => {
  const { dir, cli } = setup();
  const role = { id: "r", name: "R", description: "", prompt: "Be the reviewer." };
  const params = cli.sessionParams({
    cwd: join(dir, "space"),
    role,
    skillOverrides: { off: "off" },
    readable: ["/attachments"],
  });
  expect(params.systemPrompt).toEqual({
    mode: "append",
    content: [{ type: "text", text: "In Meatspace.\n\nthe user's rules\n\nBe the reviewer." }],
  });
  const [added] = params.additionalDirectories as string[];
  expect(readdirSync(join(added ?? "", ".agents", "skills"))).toEqual(["kept"]);
});

test("with no skill left there's no folder to add", () => {
  const { dir, claudeDir } = setup();
  expect(linkSkills(join(claudeDir, "skills"), join(dir, "x"), { kept: "off", off: "off" })).toBeUndefined();
  expect(existsSync(join(dir, "x", ".agents", "skills"))).toBe(false);
});

const notification = (update: unknown) => ({ sessionId: "s", update: update as acp.SessionUpdate });

test("skills are commands like any other, run as Codex names them, and signing out isn't offered", () => {
  const { cli } = setup();
  const listed = cli.update(
    notification({
      sessionUpdate: "available_commands_update",
      availableCommands: ["compact", "logout", "$kept"].map((name) => ({ name, description: "" })),
    }),
  );
  expect(listed?.update).toMatchObject({ availableCommands: [{ name: "compact" }, { name: "kept" }] });
  expect(cli.promptText("/kept now", "s")).toBe("$kept now");
  expect(cli.promptText("/compact", "s")).toBe("/compact");
  for (const typed of ["/logout", " /Logout", "/ logout", "\n/LOGOUT now"])
    expect(cli.promptText(typed, "s")).not.toMatch(/^\s*\//);
});

test("a linked skill is a command though the adapter lists none, and a command's output is the call's text", () => {
  const { cli } = setup();
  cli.sessionParams({ cwd: "/nowhere" });
  const listed = cli.update(notification({ sessionUpdate: "available_commands_update", availableCommands: [] }));
  expect(listed?.update).toMatchObject({ availableCommands: [{ name: "kept" }, { name: "off" }] });
  const chunk = (data: string) =>
    cli.update(
      notification({ sessionUpdate: "tool_call_update", toolCallId: "c", _meta: { terminal_output_delta: { data } } }),
    )?.update;
  chunk("one\n");
  expect(chunk("two\n")).toMatchObject({ content: [{ content: { text: "```\none\ntwo\n```" } }] });
});

test("replayed context isn't shown, the first-prompt title is dropped and the effort option goes by its name", () => {
  const { cli } = setup();
  const said = { sessionUpdate: "user_message_chunk", content: { type: "text", text: `${CONTEXT_MARK}news` } };
  expect(cli.update(notification(said))).toBeUndefined();
  const titled = cli.update(notification({ sessionUpdate: "session_info_update", title: "Brief: …" }));
  expect(titled?.update).toMatchObject({ title: undefined });
  expect(cli.configOptions([{ id: "reasoning_effort" } as acp.SessionConfigOption])?.[0]?.id).toBe("effort");
});

test("a turn Codex starts itself is told by its thread's status", () => {
  const { cli } = setup();
  const status = (type: string) => ({
    sessionUpdate: "session_info_update",
    _meta: { codex: { threadStatus: { type } } },
  });
  const start = cli.turnChange(status("active"), undefined);
  expect(start?.type).toBe("start");
  expect(cli.turnChange(status("active"), "t")).toBeUndefined();
  expect(cli.turnChange(status("idle"), "t")).toEqual({ type: "end", failed: false });
  expect(cli.turnChange(status("idle"), undefined)).toBeUndefined();
});

test("answers that would be kept for good aren't offered", () => {
  const { cli } = setup();
  const options = [
    ["allow_once", "allow_once"],
    ["accept_execpolicy_amendment", "allow_always"],
    ["allow_session", "allow_always"],
    ["allow_always", "allow_always"],
    ["cancel", "reject_once"],
  ].map(([optionId, kind]) => ({ optionId, kind, name: "" }) as acp.PermissionOption);
  expect(cli.permissionOptions(options).map((o) => o.optionId)).toEqual(["allow_once", "allow_session", "cancel"]);
});

test("Meatspace's Codex folder shares only the login, and its Ask profile reads just what's listed", () => {
  const { dir, claudeDir } = setup();
  const home = codexHome(
    { dir: join(dir, "home"), claudeDir, attachments: join(dir, "attachments") },
    { CODEX_HOME: join(dir, "theirs") },
  );
  expect(readlinkSync(join(home, "auth.json"))).toBe(join(dir, "theirs", "auth.json"));
  const config = readFileSync(join(home, "config.toml"), "utf8");
  expect(config).toContain(`default_permissions = "${ASK_PROFILE}"`);
  expect(config).toContain(`"${join(claudeDir, "skills")}" = "read"`);
  expect(config).not.toContain('":root"');
});

test("a session without the Ask mode on offer isn't run", () => {
  const { cli } = setup();
  const without = { currentModeId: "agent", availableModes: [{ id: "agent", name: "agent" }] };
  expect(() => cli.modes(without, undefined)).toThrow("Ask");
});

test("on a machine with a client, the client makes the session's parameters, and its own Ask profile is the Ask mode", () => {
  const { claudeDir } = setup();
  const askProfile = "meatspace_ask_0123456789abcdef";
  const cli = codexCli(clientMachine({ ...codexInfo(claudeDir), askProfile }), () => "In Meatspace.");
  const skillOverrides = { off: "off" as const };
  expect(cli.sessionParams({ cwd: "/there", skillOverrides })).toEqual({
    _meta: { meatspace: { instructions: "In Meatspace.", skillOverrides } },
  });
  expect(cli.promptText("/kept now", "s")).toBe("$kept now");
  expect(cli.promptText("/off now", "s")).toBe("/off now");
  expect(cli.agentModeId("default")).toBe(`permission-profile:${askProfile}`);
  // This machine's profile isn't that one's.
  expect(() => cli.modes(offered, undefined)).toThrow("Ask mode");
});

test("a session's folder is recorded as untrusted, once, so its own Codex config isn't loaded", () => {
  const { dir, cli } = setup();
  const space = join(dir, "space");
  cli.sessionParams({ cwd: space });
  cli.sessionParams({ cwd: space });
  const config = readFileSync(join(dir, "home", "config.toml"), "utf8");
  expect(config.split(`[projects.${JSON.stringify(space)}]\ntrust_level = "untrusted"`)).toHaveLength(2);
});

test("a session is given the user's active output style, and none for Claude Code's own", () => {
  const { claudeDir } = setup();
  const store = new InstructionsStore(claudeDir);
  expect(store.activeStyleText()).toBeUndefined();
  store.createOutputStyle({ id: "short", name: "Short", description: "", body: "Be brief." });
  store.setActiveStyle("Short");
  expect(store.activeStyleText()).toBe("Be brief.");
  store.setActiveStyle("Explanatory");
  expect(store.activeStyleText()).toBeUndefined();
});
