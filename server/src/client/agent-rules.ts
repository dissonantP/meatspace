import { z } from "zod";
import { CodexSetup } from "../agents/cli/codex-machine";

// What Meatspace sends to start a session with each agent CLI (agents/cli/*.ts sessionParams), and nothing else that
// CLI's adapter would take. A field added there has to be added here, or client machines refuse the session.

/** Only our own tools, served over the same connection: any other kind names a program or an address. */
const McpServers = z.array(z.strictObject({ type: z.literal("acp"), name: z.string(), serverId: z.string() }));

/** A hook that calls one of our tools: any other kind runs something. */
const ToolHook = z.strictObject({
  type: z.literal("mcp_tool"),
  server: z.literal("meatspace"),
  tool: z.string(),
  input: z.record(z.string(), z.string()).optional(),
  timeout: z.number().optional(),
});
const Hooks = z.record(
  z.string(),
  z.array(z.strictObject({ matcher: z.string().optional(), hooks: z.array(ToolHook) })),
);

const AgentDefinition = z.strictObject({
  description: z.string(),
  prompt: z.string(),
  tools: z.array(z.string()).optional(),
  model: z.string().optional(),
});

const ClaudeOptions = z.strictObject({
  env: z.strictObject({
    MEATSPACE: z.string(),
    MEATSTICK: z.string(),
    CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: z.string().regex(/^\d+$/),
  }),
  settings: z
    .strictObject({ skillOverrides: z.record(z.string(), z.string()).optional(), hooks: Hooks.optional() })
    .optional(),
  agent: z.string().optional(),
  agents: z.record(z.string(), AgentDefinition).optional(),
});

/** What a Codex session is told; this machine makes the rest of its parameters (see agents/cli/codex-machine.ts). */
export const CodexSession = z.strictObject({
  cwd: z.string(),
  sessionId: z.string().optional(),
  mcpServers: McpServers,
  _meta: z.strictObject({ meatspace: CodexSetup }),
});

const session = { cwd: z.string(), sessionId: z.string().optional(), mcpServers: McpServers };

export const ClaudeSession = z.strictObject({
  ...session,
  _meta: z.strictObject({ claudeCode: z.strictObject({ options: ClaudeOptions }) }),
});
