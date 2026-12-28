/** The Meatspace tools whose call says something to another agent. */
const SENDING = ["message_agent", "report", "start_worker", "create_space"] as const;
export type SendingTool = (typeof SENDING)[number];

/**
 * The sending tool a call is of, and its arguments, if it is one: by the Claude adapter's tool `name`,
 * or by Codex's input, which says the server and the tool.
 */
export function sendingCall(
  name: string | undefined,
  input: unknown,
): { tool: SendingTool; args: unknown } | undefined {
  const codex = input as { server?: unknown; tool?: unknown; arguments?: unknown } | null | undefined;
  const [called, args] =
    codex?.server === "meatspace"
      ? [codex.tool, codex.arguments]
      : [/^mcp__meatspace__(.+)$/.exec(name ?? "")?.[1], input];
  const tool = SENDING.find((t) => t === called);
  return tool && { tool, args };
}
