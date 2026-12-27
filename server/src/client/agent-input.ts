import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import type { LoosestMode } from "@meatspace/shared";
import { z } from "zod";
import { allowsMode } from "../agents/cli/loosest";

// What the server may send an agent here. ACP lets its client name programs to run (MCP servers, hooks, a CLI's own
// options), so only what Meatspace itself sends gets through (see ./held-agents.ts).

/** What a session may be started or loaded with, and how loose it may be. */
export type InputRules = {
  /** The session's parameters beyond ACP's own `cwd` and `mcpServers`, as one schema. */
  session: z.ZodType;
  /** The folders a session may work in, as they're set now. */
  folders: () => readonly string[];
  /** The loosest permission mode, as it's set now. */
  loosestMode: () => LoosestMode;
  /** What this machine adds to a session's parameters, once they're checked. */
  prepare?: (params: Record<string, unknown>) => Record<string, unknown>;
};

/**
 * What an adapter, or the CLI under it, does itself when a prompt starts with it, with no permission asked: `/plugin` installs
 * things that run in every session here from then on, `/config` changes the user's
 * settings, and the rest change this machine's login or who else can reach it.
 */
const OWN_COMMANDS = /^\s*\/\s*(plugins?|marketplace|config|settings|remote-control|rc|login|logout)(?!\S)/i;

/** Whether `path` is one of `folders` or inside one, by its real path here. */
export function isInside(path: string, folders: readonly string[]): boolean {
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    return false;
  }
  return folders.some((folder) => {
    const rel = relative(folder, real);
    return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
  });
}

/** The command in a prompt that works only on the machine itself, if it starts with one. */
export function ownCommandIn(prompt: readonly { text?: unknown; uri?: unknown; resource?: unknown }[]) {
  // The adapters make text of a link and of an attached text too.
  const texts = prompt.flatMap(({ text, uri, resource }) => [text, uri, (resource as { text?: unknown })?.text]);
  const own = texts.map((text) => OWN_COMMANDS.exec(typeof text === "string" ? text : "")?.[1]).find(Boolean);
  return own && `/${own} works only on the machine itself`;
}

export const modeRefused = (loosest: LoosestMode, mode: string) =>
  allowsMode(loosest, mode) ? undefined : `this machine allows no looser permission mode than ${loosest}`;

/** What the check makes of a session's parameters, never what came. Fails if it mustn't be started here. */
function checkedSession(params: unknown, rules: InputRules): Record<string, unknown> {
  const session = rules.session.safeParse(params);
  if (!session.success) throw new Error(`this machine doesn't take that session: ${z.prettifyError(session.error)}`);
  const { cwd } = session.data as { cwd: string };
  const folders = rules.folders();
  if (!isInside(cwd, folders)) throw new Error(`${cwd} isn't in a folder this machine allows (${folders.join(", ")})`);
  return session.data as Record<string, unknown>;
}

/** The parameters a session is started or loaded with here. Fails if it mustn't be. */
export function sessionParams(params: unknown, rules: InputRules): Record<string, unknown> {
  const checked = checkedSession(params, rules);
  try {
    return rules.prepare?.(checked) ?? checked;
  } catch (e) {
    throw new Error(`this machine couldn't set the session up: ${e instanceof Error ? e.message : e}`);
  }
}
