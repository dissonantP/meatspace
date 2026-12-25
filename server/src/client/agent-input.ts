import { once } from "node:events";
import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import type { Writable } from "node:stream";
import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { z } from "zod";

// What the server may send an agent here. ACP lets its client name programs to run (MCP servers, hooks, a CLI's own
// options), so only what Meatspace itself sends gets through; the rest is answered with an error, here.

/** What a session may be started or loaded with; everything else is refused. */
export type InputRules = {
  /** The session's parameters beyond ACP's own `cwd` and `mcpServers`, as one schema. */
  session: z.ZodType;
  /** The folders a session may work in, as they're set now. */
  folders: () => readonly string[];
  /** What this machine adds to a session's parameters, once they're checked. */
  prepare?: (params: Record<string, unknown>) => Record<string, unknown>;
};

/** The requests and notifications of ACP that Meatspace makes. `mcp/message` carries its tools' own. */
const METHODS = new Set([
  "initialize",
  "session/new",
  "session/load",
  "session/close",
  "session/prompt",
  "session/cancel",
  "session/set_mode",
  "session/set_config_option",
  "_session/steering",
  "mcp/message",
  "auth/status",
  "$/cancel_request",
]);

const Message = z.looseObject({
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
});
/**
 * What an adapter, or the CLI under it, does itself when a prompt starts with it, with no permission asked: `/plugin` installs
 * things that run in every session here from then on, `/config` changes the user's
 * settings, and the rest change this machine's login or who else can reach it.
 */
const OWN_COMMANDS = /^\s*\/\s*(plugins?|marketplace|config|settings|remote-control|rc|login|logout)(?!\S)/i;
const PROMPTS = new Set(["session/prompt", "_session/steering"]);
const Text = z.string().optional();
const Block = z.looseObject({
  type: z.string(),
  text: Text,
  uri: Text,
  resource: z.looseObject({ text: Text }).optional(),
});
const Prompt = z.looseObject({ prompt: z.array(Block) });
const Initialize = z.looseObject({ protocolVersion: z.literal(PROTOCOL_VERSION) });

const STARTS_SESSION = new Set(["session/new", "session/load"]);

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

/** Why the message mustn't reach the agent; undefined if it may. */
export function refusal(message: unknown, rules: InputRules): string | undefined {
  const parsed = Message.safeParse(message);
  if (!parsed.success) return "not a message";
  const { method, params } = parsed.data;
  // An answer to something the agent asked.
  if (method === undefined) return undefined;
  if (!METHODS.has(method)) return `this machine doesn't take ${method}`;
  if (method === "initialize" && !Initialize.safeParse(params).success)
    return "this machine speaks another ACP version";
  if (PROMPTS.has(method)) {
    const prompt = Prompt.safeParse(params);
    if (!prompt.success) return "not a prompt";
    // The adapters make text of a link and of an attached text too.
    const texts = prompt.data.prompt.flatMap(({ text, uri, resource }) => [text, uri, resource?.text]);
    const own = texts.map((text) => OWN_COMMANDS.exec(text ?? "")?.[1]).find(Boolean);
    return own && `/${own} works only on the machine itself`;
  }
  if (!STARTS_SESSION.has(method)) return undefined;
  const session = rules.session.safeParse(params);
  if (!session.success) return `this machine doesn't take that session: ${z.prettifyError(session.error)}`;
  const { cwd } = session.data as { cwd: string };
  const folders = rules.folders();
  return isInside(cwd, folders) ? undefined : `${cwd} isn't in a folder this machine allows (${folders.join(", ")})`;
}

/** One line at most: a prompt with its attachments. */
const LONGEST_LINE = 64 * 1024 * 1024;

/** Nothing more can be read of the input. */
export class TooLongError extends Error {}

/** Passes the server's messages (one JSON value a line) on to the agent, but for the ones it mustn't have, which `answer` gets an error for. */
export class CheckedInput {
  /** How many bytes have been taken in all. */
  taken = 0;
  private partial: Buffer[] = [];
  private partialSize = 0;
  private working: Promise<void> = Promise.resolve();

  constructor(
    private readonly rules: InputRules,
    private readonly stdin: Writable,
    private readonly answer: (line: Uint8Array) => void,
  ) {}

  /** Resolves when the agent can take more. In order, also when a new connection takes over in the middle of one. */
  write(chunk: Uint8Array): Promise<void> {
    this.taken += chunk.length;
    this.working = this.working.then(() => this.read(chunk));
    return this.working;
  }

  private async read(chunk: Uint8Array) {
    let rest = Buffer.from(chunk);
    for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
      const line = Buffer.concat([...this.partial, rest.subarray(0, end)]).toString();
      this.partial = [];
      this.partialSize = 0;
      rest = rest.subarray(end + 1);
      if (line.trim()) await this.pass(line);
    }
    this.partialSize += rest.length;
    if (this.partialSize > LONGEST_LINE) throw new TooLongError("a message from the server is too long");
    if (rest.length) this.partial.push(rest);
  }

  private async pass(line: string) {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    let why = refusal(message, this.rules);
    let sent = message;
    if (why === undefined) {
      const { method, params } = message as { method?: string; params?: unknown };
      try {
        if (method && STARTS_SESSION.has(method)) {
          // What the check made of it: a schema passes over some names, like __proto__.
          const checked = this.rules.session.parse(params) as Record<string, unknown>;
          sent = { ...(message as object), params: this.rules.prepare?.(checked) ?? checked };
        }
      } catch (e) {
        why = `this machine couldn't set the session up: ${e instanceof Error ? e.message : e}`;
      }
    }
    if (why === undefined) {
      // Written anew, so the agent reads exactly what was checked.
      if (!this.stdin.write(`${JSON.stringify(sent)}\n`))
        await Promise.race([once(this.stdin, "drain"), once(this.stdin, "close")]);
      return;
    }
    console.error(`refused from the server: ${why}`);
    const { id, method } = (message ?? {}) as { id?: unknown; method?: unknown };
    // Only a request takes an answer.
    if (id !== undefined && method !== undefined)
      this.answer(Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: why } })}\n`));
  }
}
