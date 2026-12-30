import type { acp, PermissionItem } from "@meatspace/shared";

/** A call of one of Meatspace's own tools. `addressee` names a linked Meatspace's address in it. */
export type MeatspaceCall = { tool: string; args: Record<string, unknown>; addressee?: PermissionItem["addressee"] };

const record = (v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/**
 * The Meatspace tool a call is of, if it is one. Claude names the tool in `_meta`; Codex gives its server, tool and
 * arguments as the input, and titles the call by them. A title alone never counts: a command's title is the command.
 */
export function meatspaceCall(
  toolCall: acp.ToolCallUpdate,
  addressee?: PermissionItem["addressee"],
): MeatspaceCall | undefined {
  const call = ownCall(toolCall);
  return call && addressee ? { ...call, addressee } : call;
}

function ownCall(toolCall: acp.ToolCallUpdate): MeatspaceCall | undefined {
  const input = record(toolCall.rawInput) ?? {};
  const name = (record(toolCall._meta?.claudeCode)?.toolName ?? undefined) as unknown;
  if (typeof name === "string") {
    // Another server's key may start the same way; Claude also says which server it is.
    const from = record(record(toolCall._meta?.claudeCode)?.mcpServer)?.name;
    if (from !== undefined && from !== "meatspace") return undefined;
    const tool = /^mcp__meatspace__(\w+)$/.exec(name)?.[1];
    return tool ? { tool, args: input } : undefined;
  }
  const { server, tool, arguments: args } = input;
  if (server !== "meatspace" || typeof tool !== "string" || toolCall.title !== `meatspace: ${tool}`) return undefined;
  return { tool, args: record(args) ?? {} };
}

/** What a tool does, ending where the space it acts on is named, by the argument that says which. */
const PHRASES: Record<string, { does: string; to?: string; own?: string }> = {
  message_agent: { does: "Send a message to", to: "spaceId" },
  report: { does: "Send a report to its manager" },
  create_space: { does: "Make a space under", to: "parentId", own: "itself" },
  start_worker: { does: "Start a worker under itself" },
  delete_space: { does: "Delete the space", to: "spaceId" },
  sleep_agent: { does: "Put to sleep the agent of", to: "spaceId" },
  wake_agent: { does: "Wake the agent of", to: "spaceId" },
  cancel_turn: { does: "Cancel the turn of", to: "spaceId" },
  set_description: { does: "Set the description of", to: "spaceId", own: "its own space" },
  app_api: { does: "Call Meatspace's API" },
};

/**
 * The call in words: what it does, which space it does that to (by id, or `own` when it names none), and the
 * arguments that leaves to show. No argument is dropped.
 */
export function phraseOf({ tool, args }: MeatspaceCall) {
  const phrase = PHRASES[tool] ?? { does: `Use Meatspace's ${tool.replaceAll("_", " ")}` };
  const target = phrase.to ? args[phrase.to] : undefined;
  const id = typeof target === "string" ? target : undefined;
  const rest = Object.entries(args).filter(([key]) => !(id !== undefined && key === phrase.to));
  return { does: phrase.does, id, own: target === undefined ? phrase.own : undefined, rest };
}

/** The name of the linked Meatspace's space `id` addresses, if it's one. */
export const addresseeName = ({ addressee }: MeatspaceCall, id: string) =>
  addressee?.address === id ? addressee.name : undefined;

/** What a call does, in a line, naming its space by `nameOf`. */
export function sayCall(call: MeatspaceCall, nameOf: (id: string) => string | undefined): string {
  const { does, id, own } = phraseOf(call);
  const target = id === undefined ? own : visible(addresseeName(call, id) ?? nameOf(id) ?? id);
  return target ? `${does} ${target}` : does;
}

/**
 * Characters that show as nothing or reorder what's around them (variation selectors and blank lookalikes too). Left
 * alone are what makes an emoji: a joiner between pictographs, and the selector after one or after a keycap's base.
 */
const UNSEEN =
  /(?!(?<=\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u{FE0F})\u{200D}(?=\p{Extended_Pictographic}))(?!(?<=[\p{Extended_Pictographic}#*0-9])[\u{FE0E}\u{FE0F}])(?![\n\t])[\p{C}\p{Default_Ignorable_Code_Point}\u{2028}\u{2029}\u{2800}\u{1D159}]/gu;

/** `text` with what couldn't be seen written out, as ⟨U+202E⟩, so what's approved is what shows. */
export const visible = (text: string) =>
  text.replace(UNSEEN, (c) => `⟨U+${c.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}⟩`);

/** An argument's value as text. */
export const valueText = (value: unknown) =>
  visible(typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value)));
