import type * as acp from "@agentclientprotocol/sdk";
import { sendingCall } from "@meatspace/shared";
import { type ActivityInput, summarize } from "../activity/log";
import { backgroundTaskOf } from "./async-tasks";
import { toolNameOf } from "./toolName";

/**
 * The activity in a live ACP update, or undefined if it has none worth logging. `modesKnown`:
 * whether the session has its modes yet (a mode update before that is history being replayed).
 * `shown`: a tool call as shown so far, so a new title is logged.
 */
export function activityOf(
  update: acp.SessionUpdate,
  modesKnown: boolean,
  shown: (toolCallId: string) => acp.ToolCall | undefined,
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
        ...(update.rawInput !== undefined ? { input: inputOf(name, update.rawInput) } : {}),
      };
    }
    case "tool_call_update": {
      // Only status, title and output changes: updates also stream things like partial input.
      const output = update.rawOutput ?? update.content ?? undefined;
      const call = shown(update.toolCallId);
      const retitled = !!update.title && update.title !== call?.title;
      if (!update.status && output === undefined && !retitled) return undefined;
      // What it says to another agent streams in after the call's first report: logged once it's done.
      const done = update.status === "completed" || update.status === "failed";
      const input = done ? (update.rawInput ?? call?.rawInput) : undefined;
      const sent = sendingCall(toolNameOf(update), input);
      return {
        type: "tool_call",
        toolCallId: update.toolCallId,
        ...(update.title ? { title: update.title } : {}),
        ...(update.status ? { status: update.status } : {}),
        ...(sent ? { input: JSON.stringify(input) } : {}),
        ...(output !== undefined ? { output: summarize(output) } : {}),
      };
    }
    case "current_mode_update":
      return modesKnown ? { type: "mode_change", modeId: update.currentModeId, by: "agent" } : undefined;
    default:
      return undefined;
  }
}

/** A call's input as logged: whole if it's words to another agent, which the chat shows (see history.ts). */
const inputOf = (name: string | undefined, input: unknown) =>
  sendingCall(name, input) ? JSON.stringify(input) : summarize(input);
