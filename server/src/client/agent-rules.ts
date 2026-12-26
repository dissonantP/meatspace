import { z } from "zod";
import { CodexSetup } from "../agents/cli/codex-machine";

// What Meatspace sends to start a session with each agent CLI (agents/cli/*.ts sessionParams), and nothing else that
// CLI's adapter would take. A field that isn't here is dropped: the agent gets what the check made of the parameters,
// never what came. So a newer server's sessions still start, without what's new. A field with a value that isn't allowed
// refuses the session. A field added there has to be added here to reach client machines, in a new release (release.ts);
// one that restricts the agent needs a new PROTOCOL too, or older clients would run it without the restriction.

/** Only our own tools, served over the same connection: any other kind names a program or an address. */
const McpServers = z.array(z.object({ type: z.literal("acp"), name: z.string(), serverId: z.string() }));

/** A hook that calls one of our tools: any other kind runs something. */
const ToolHook = z.object({
  type: z.literal("mcp_tool"),
  server: z.literal("meatspace"),
  tool: z.string(),
  input: z.record(z.string(), z.string()).optional(),
  timeout: z.number().optional(),
});
const OnEvent = z.array(z.object({ matcher: z.string().optional(), hooks: z.array(ToolHook) })).optional();
/** Only the events ours are for: the answer to some others (PreToolUse, PermissionRequest) is itself a permission. */
const Hooks = z.object({ UserPromptSubmit: OnEvent, SessionStart: OnEvent, Stop: OnEvent, StopFailure: OnEvent });

const AgentDefinition = z.object({
  description: z.string(),
  prompt: z.string(),
  tools: z.array(z.string()).optional(),
  model: z.string().optional(),
});

const Digits = z.string().regex(/^\d+$/);

const ClaudeOptions = z.object({
  env: z.object({
    MEATSPACE: z.string(),
    MEATSTICK: z.string(),
    CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: Digits,
    MCP_TOOL_TIMEOUT: Digits.optional(),
    CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: Digits.optional(),
    CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: Digits.optional(),
  }),
  settings: z
    .object({ skillOverrides: z.record(z.string(), z.string()).optional(), hooks: Hooks.optional() })
    .optional(),
  agent: z.string().optional(),
  agents: z.record(z.string(), AgentDefinition).optional(),
});

/** What a Codex session is told; this machine makes the rest of its parameters (see agents/cli/codex-machine.ts). */
export const CodexSession = z.object({
  cwd: z.string(),
  sessionId: z.string().optional(),
  mcpServers: McpServers,
  _meta: z.object({ meatspace: z.object(CodexSetup.shape) }),
});

const session = { cwd: z.string(), sessionId: z.string().optional(), mcpServers: McpServers };

export const ClaudeSession = z.object({
  ...session,
  _meta: z.object({ claudeCode: z.object({ options: ClaudeOptions }) }),
});
