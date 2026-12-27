import type { SessionNotification } from "@agentclientprotocol/sdk";

/**
 * The SDK checks every `session/update` against its schema, which lists only ACP's own updates, and one that fails
 * (each `async_task_*` the adapter sends) aborts the message's handling, so it never reached us: no background work was
 * ever seen, and a killed Monitor woke nobody. So the stream sends those under another method, which has our own handler.
 */
export const ASYNC_TASK_METHOD = "_meatspace/session_update";

export function routeAsyncTasks<M>(message: M): M {
  const m = message as { method?: unknown; params?: { update?: { sessionUpdate?: unknown } } };
  const kind = m.method === "session/update" ? m.params?.update?.sessionUpdate : undefined;
  // Compaction updates aren't in the schema either (Codex sends them).
  return typeof kind === "string" && (kind.startsWith("async_task_") || kind === "compaction_update")
    ? { ...message, method: ASYNC_TASK_METHOD }
    : message;
}

/** The params of an update sent as ASYNC_TASK_METHOD, checked only for their shape. */
export function sessionNotificationOf(params: unknown): SessionNotification {
  const p = params as { sessionId?: unknown; update?: { sessionUpdate?: unknown } } | null;
  if (typeof p?.sessionId !== "string" || typeof p.update?.sessionUpdate !== "string") {
    throw new Error("a session update needs a sessionId and an update with a sessionUpdate");
  }
  return params as SessionNotification;
}
