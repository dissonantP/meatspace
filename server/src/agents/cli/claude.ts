import type { SkillOverrides } from "@meatspace/shared";
import { ASYNC_TASKS_CAPABILITY_META, turnChange } from "../async-tasks";
import type { Guard } from "../held";
import type { SessionRole } from "../runtime";
import { type AgentCli, isContext } from "./cli";

/** Idle compaction (the adapter's) only runs above this share of a session's context window. */
export const IDLE_COMPACT_SHARE = 0.4;
/** The window assumed for a session whose size isn't known yet (a new one): the 1M window. */
export const DEFAULT_CONTEXT_WINDOW = 1_000_000;

/**
 * `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` for a session with this window: the adapter reads it once, when the
 * session starts, so a later model or window change takes effect at the next load. The adapter floors it at
 * 100k, so a 200k window compacts from 100k (50%), not 80k.
 */
export const idleCompactMinTokens = (windowSize = DEFAULT_CONTEXT_WINDOW) =>
  String(Math.round(windowSize * IDLE_COMPACT_SHARE));

/**
 * Claude Code's own limits on a call of our tools, which would fail it after 60 seconds, or 5 minutes without news of it,
 * and move it to the background after 2: all off, as our server has its own (../../agent-api/time-limit.ts).
 * They can't be set for our tools alone: a call to another MCP server that hangs goes on too, until the user stops it, unless that
 * server has a `timeout` of its own.
 */
const TOOL_TIMES = {
  // It has no "none": a day.
  MCP_TOOL_TIMEOUT: String(24 * 60 * 60_000),
  CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0",
  CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: "0",
};

/** How long a hook waits for us, in seconds: a day, as it goes on while the server restarts. Ours is shorter (see above). */
const HOOK_TIMEOUT_S = 24 * 60 * 60;

/**
 * What the claude-agent-acp adapter is told about a session beyond ACP, as SDK options:
 * - `MEATSPACE=1` in its environment, on any host, so instructions (a CLAUDE.md, skills) can tell
 *   they run inside Meatspace and use its tools rather than a terminal multiplexer's. The adapter
 *   adds it to its own environment. `MEATSTICK=1` goes with it, the name before the rename, which
 *   existing instructions still test for.
 * - its role, if any, as Claude Code's main-thread agent (the SDK's `agent` and `agents` options,
 *   like `claude --agent`), which uses the role's prompt and tools.
 * - `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`: 40% of the session's context window (`windowSize`, if known).
 * - `TOOL_TIMES`, so a call of our tools can take as long as it needs.
 * - the skill overrides, as the SDK's `settings` option (its flag-settings layer, above the user's
 *   and project's settings), so Meatspace's own config decides which skills a session sees.
 * - `readable` as the SDK's `additionalDirectories`: folders the session may read without asking (the attachments).
 * - with `guard`, a PreToolUse hook running it before every tool call (see ../held.ts).
 * - with `tools`, a Stop hook calling `turn_stopped`, which tells us a turn Claude Code started itself is over (and a
 *   StopFailure hook, which runs instead when the turn dies on an API error), and
 *   a UserPromptSubmit hook that calls the session's `pending_briefing` tool (an MCP tool hook, so it
 *   needs no network or token, on any host): it fires on every turn, including those Claude Code starts by itself
 *   with no prompt of ours to carry the briefing, and adds what the tool answers as context. It's also given the
 *   prompt, which may be a workflow's `/name`. A SessionStart hook after a compaction calls `after_compaction`,
 *   which tells the session again what it may have lost.
 */
export function sessionMeta(
  role: SessionRole | undefined,
  skillOverrides: SkillOverrides = {},
  tools?: boolean,
  windowSize?: number,
  readable?: readonly string[],
  guard?: Guard,
) {
  const env = {
    MEATSPACE: "1",
    MEATSTICK: "1",
    CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: idleCompactMinTokens(windowSize),
    ...TOOL_TIMES,
  };
  const call = (tool: string, input: Record<string, string> = {}) => ({
    hooks: [{ type: "mcp_tool", server: "meatspace", tool, input, timeout: HOOK_TIMEOUT_S }],
  });
  const hooks = tools
    ? {
        // Every tool call, whatever the mode and the user's rules: what holds a session (see ../held.ts). It refuses
        // if it can't run.
        ...(guard && { PreToolUse: [{ hooks: [{ type: "command", ...guard, timeout: 30, onFailure: "block" }] }] }),
        UserPromptSubmit: [call("pending_briefing", { prompt: "${prompt}" })],
        SessionStart: [{ matcher: "compact", ...call("after_compaction") }],
        Stop: [call("turn_stopped")],
        StopFailure: [call("turn_stopped", { error: "${error}" })],
      }
    : undefined;
  const dirs = readable?.length ? { additionalDirectories: [...readable] } : {};
  const flags = { ...(Object.keys(skillOverrides).length ? { skillOverrides } : {}), ...(hooks ? { hooks } : {}) };
  const settings = Object.keys(flags).length ? { settings: flags } : {};
  if (!role) return { _meta: { claudeCode: { options: { env, ...dirs, ...settings } } } };
  const definition = {
    description: role.description || role.name,
    prompt: role.prompt,
    ...(role.tools ? { tools: role.tools } : {}),
    ...(role.model ? { model: role.model } : {}),
  };
  return {
    _meta: {
      claudeCode: { options: { env, ...dirs, ...settings, agent: role.id, agents: { [role.id]: definition } } },
    },
  };
}

/** The claude-agent-acp adapter, whose names are the ones Meatspace uses: nothing is translated. */
export const claudeCli: AgentCli = {
  id: "claude",
  // Form elicitations, so Claude keeps AskUserQuestion (the adapter drops it without them). asyncTasks,
  // backgroundSubagents: Claude Code's own turns, started when background work finishes, are reported
  // (see ../async-tasks.ts).
  clientCapabilities: { elicitation: { form: {} }, _meta: ASYNC_TASKS_CAPABILITY_META },
  // Its hooks bring a turn's context and tell of turns it starts itself.
  needsContext: false,
  sessionParams: ({ role, skillOverrides, tools, windowSize, readable, guard }) =>
    sessionMeta(role, skillOverrides, tools, windowSize, readable, guard),
  promptText: (text) => text,
  roleModel: (role) => (role?.model === "inherit" ? undefined : role?.model),
  effortId: "effort",
  configOptions: (options) => options,
  modes: (modes) => modes,
  agentModeId: (modeId) => modeId,
  permissionOptions: (options) => options,
  startMode: (modeId) => modeId,
  update: (notification) => (isContext(notification) ? undefined : notification),
  turnChange,
};
