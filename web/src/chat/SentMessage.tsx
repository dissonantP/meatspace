import { plainReply, type SendingTool, sendingCall } from "@meatspace/shared";
import type { Space } from "../spaces/spaces";
import { TextRow } from "./TextRow";
import { type ToolCallItem, type ToolMark, ToolMarks, ToolOutput } from "./ToolRow";

/** What a call said to another agent: to whom (a space's id or its name; a report goes to the manager) and the text. */
export type Sent = { tool: SendingTool; spaceId?: string; name?: string; text: string };

/** Which argument of each tool is the words to the other agent. */
const WORDS = { message_agent: "text", report: "text", start_worker: "brief", create_space: "preamble" } as const;

/** What a tool call said to another agent, if it did; a space made without a word to it says nothing. */
export function sentOf({ name, toolCall }: ToolCallItem): Sent | undefined {
  const call = sendingCall(name, toolCall.rawInput);
  const args = (call?.args ?? {}) as Record<string, unknown>;
  const string = (v: unknown) => (typeof v === "string" ? v : undefined);
  const text = call && string(args[WORDS[call.tool]]);
  if (!call || !text?.trim()) return undefined;
  return { tool: call.tool, spaceId: string(args.spaceId), name: string(args.name), text };
}

/** Who it went to, and how it was given if it wasn't a plain message. */
function headingOf({ tool, spaceId, name }: Sent, parent: string | undefined, spaceOf: SpaceOf) {
  if (tool === "report") return `Report to ${managerOf(parent, spaceOf)?.name ?? "its manager"}`;
  if (tool === "message_agent") return `To ${(spaceId && spaceOf(spaceId)?.name) || "another agent"}`;
  return `Brief to ${name ?? "a new space"}`;
}

type SpaceOf = (id: string) => Space | undefined;

/** Where a report goes: the nearest space above that has an agent. */
function managerOf(parent: string | undefined, spaceOf: SpaceOf): Space | undefined {
  const space = parent ? spaceOf(parent) : undefined;
  return !space || space.agentId ? space : managerOf(space.parent, spaceOf);
}

/** A message the agent sent, whole until closed by hand; `parent` is its space's. */
export function SentMessage({
  sent,
  tool,
  mark,
  parent,
  spaceOf,
}: {
  sent: Sent;
  tool: ToolCallItem;
  /** How its permission request was answered. */
  mark?: ToolMark;
  parent: string | undefined;
  spaceOf: SpaceOf;
}) {
  return (
    <TextRow
      className="ms-agent-msg"
      icon="send"
      name={headingOf(sent, parent, spaceOf)}
      text={plainReply(sent.text)}
      defaultOpen
      actions={<ToolMarks item={tool} mark={mark} />}
      // Why it didn't go.
      after={tool.toolCall.status === "failed" && <ToolOutput content={tool.toolCall.content ?? []} />}
    />
  );
}
