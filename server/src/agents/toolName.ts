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

/**
 * The update with its tool's name, `known` from the call's earlier ones: the adapter leaves out what it has already
 * said of a call, so later updates, like the one that finishes it, often don't name the tool.
 */
export function withToolName<U extends { _meta?: { [key: string]: unknown } | null }>(update: U, known: string): U {
  if (toolNameOf(update)) return update;
  const claudeCode = update._meta?.claudeCode as object | undefined;
  return { ...update, _meta: { ...update._meta, claudeCode: { ...claudeCode, toolName: known } } };
}
