import type { acp } from "@meatspace/shared";

/** The command being typed: the word after a "/" that starts the message, while nothing follows it. */
export const slashQuery = (text: string) => /^\/(\S*)$/.exec(text)?.[1];

/** The message is just `/clear`: the ACP adapter doesn't offer it, so the composer starts a new conversation itself. */
export const isClearCommand = (text: string) => /^\/clear$/i.test(text.trim());

/** The commands whose names contain `query`, ignoring case: those that start with it first, each group in the agent's order. */
export function matchCommands(commands: acp.AvailableCommand[], query: string): acp.AvailableCommand[] {
  const q = query.toLowerCase();
  const at = (c: acp.AvailableCommand) => c.name.toLowerCase().indexOf(q);
  const found = commands.filter((c) => at(c) >= 0);
  return [...found.filter((c) => at(c) === 0), ...found.filter((c) => at(c) > 0)];
}
