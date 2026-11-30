import type * as acp from "@agentclientprotocol/sdk";
import { type ActivityInput, summarize } from "../activity/log";
import { backgroundTaskOf } from "./async-tasks";
import { toolNameOf } from "./toolName";

/**
 * The activity in a live ACP update, or undefined if it has none worth logging. `modesKnown`:
 * whether the session has its modes yet (a mode update before that is history being replayed).
 * `toolTitle`: a tool call's title as shown so far, so a new one is logged.
 */
export function activityOf(
  update: acp.SessionUpdate,
  modesKnown: boolean,
  toolTitle: (toolCallId: string) => string | undefined,
): ActivityInput | undefined {
  const background = backgroundTaskOf(update);
  if (background) return background;
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
    case "agent_thought_chunk": {
      const { content, messageId } = update;
      return {
        type: "chunk",
        role: update.sessionUpdate === "agent_message_chunk" ? "agent" : "thought",
        messageId,
        text: content.type === "text" ? content.text : `[${content.type}]`,
      };
    }
    case "tool_call": {
      const name = toolNameOf(update);
      return {
        type: "tool_call",
        toolCallId: update.toolCallId,
        ...(name && { name }),
        title: update.title,
        ...(update.kind ? { kind: update.kind } : {}),
        ...(update.status ? { status: update.status } : {}),
        ...(update.rawInput !== undefined ? { input: summarize(update.rawInput) } : {}),
      };
    }
    case "tool_call_update": {
      // Only status, title and output changes: updates also stream things like partial input.
      const output = update.rawOutput ?? update.content ?? undefined;
      const retitled = !!update.title && update.title !== toolTitle(update.toolCallId);
      if (!update.status && output === undefined && !retitled) return undefined;
      return {
        type: "tool_call",
        toolCallId: update.toolCallId,
        ...(update.title ? { title: update.title } : {}),
        ...(update.status ? { status: update.status } : {}),
        ...(output !== undefined ? { output: summarize(output) } : {}),
      };
    }
    case "current_mode_update":
      return modesKnown ? { type: "mode_change", modeId: update.currentModeId, by: "agent" } : undefined;
    default:
      return undefined;
  }
}
