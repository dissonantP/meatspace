/**
 * The agent's own name for the tool behind a tool call or update (e.g. `Read`, `Bash`), if it gives
 * one. ACP has no field for it; the Claude adapter puts it in `_meta.claudeCode.toolName`.
 */
export function toolNameOf(update: { _meta?: { [key: string]: unknown } | null }): string | undefined {
  const claudeCode = update._meta?.claudeCode;
  const name =
    claudeCode && typeof claudeCode === "object" ? (claudeCode as { toolName?: unknown }).toolName : undefined;
  return typeof name === "string" && name ? name : undefined;
}
