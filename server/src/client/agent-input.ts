import { once } from "node:events";
import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import type { Writable } from "node:stream";
import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import type { LoosestMode } from "@meatspace/shared";
import { z } from "zod";
import { allowsAnswer, allowsMode } from "../agents/cli/loosest";
import type { AgentSessions } from "./agent-sessions";

// What the server may send an agent here. ACP lets its client name programs to run (MCP servers, hooks, a CLI's own
// options), so only what Meatspace itself sends gets through; the rest is answered with an error, here.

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

/** The requests and notifications of ACP that Meatspace makes. `mcp/message` carries its tools' own. */
export const METHODS = new Set([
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
const Prompt = z.looseObject({ sessionId: z.string(), prompt: z.array(Block) });
const SetMode = z.looseObject({ modeId: z.string() });
/** The options Meatspace sets. An adapter has others, the permission mode among them. */
export const OPTIONS = ["model", "effort", "reasoning_effort"] as const;
const SetOption = z.looseObject({ configId: z.enum(OPTIONS) });
const Answer = z.looseObject({
  result: z.looseObject({ outcome: z.looseObject({ outcome: z.literal("selected"), optionId: z.string() }) }),
});
const Initialize = z.looseObject({ protocolVersion: z.literal(PROTOCOL_VERSION) });

const STARTS_SESSION = new Set(["session/new", "session/load"]);
/** What a session's mode is known from. */
const NEEDS_ANSWER = new Set([...STARTS_SESSION, "session/set_mode"]);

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
export function refusal(message: unknown, rules: InputRules, sessions: AgentSessions): string | undefined {
  const parsed = Message.safeParse(message);
  if (!parsed.success) return "not a message";
  const { method, params } = parsed.data;
  if (method === undefined) {
    // An answer to something the agent asked. Of those, only one that picks an option gives a permission.
    const outcome = z.looseObject({ result: z.looseObject({ outcome: z.unknown() }) }).safeParse(message);
    if (!outcome.success || !isSelection(outcome.data.result.outcome)) return undefined;
    const answer = Answer.safeParse(message);
    if (!answer.success) return "not an answer";
    const { optionId } = answer.data.result.outcome;
    return allowsAnswer(rules.loosestMode(), optionId)
      ? undefined
      : `this machine doesn't allow the answer ${optionId}`;
  }
  if (!METHODS.has(method)) return `this machine doesn't take ${method}`;
  const { id } = parsed.data;
  if (id !== undefined && sessions.owes(id)) return `another request with the id ${id} isn't answered yet`;
  if (id === undefined && NEEDS_ANSWER.has(method)) return `${method} without an id`;
  if (method === "initialize" && !Initialize.safeParse(params).success)
    return "this machine speaks another ACP version";
  if (method === "session/set_mode") {
    const mode = SetMode.safeParse(params);
    if (!mode.success) return "not a mode";
    const loosest = rules.loosestMode();
    return allowsMode(loosest, mode.data.modeId)
      ? undefined
      : `this machine allows no looser permission mode than ${loosest}`;
  }
  if (method === "session/set_config_option" && !SetOption.safeParse(params).success)
    return "this machine doesn't take that option";
  if (PROMPTS.has(method)) {
    const prompt = Prompt.safeParse(params);
    if (!prompt.success) return "not a prompt";
    // A session starts in a mode of the agent's choosing, and goes on in the one it was left in.
    const [loosest, mode] = [rules.loosestMode(), sessions.modeOf(prompt.data.sessionId)];
    if (loosest !== "bypassPermissions" && (mode === undefined || !allowsMode(loosest, mode)))
      return `this machine allows no looser permission mode than ${loosest}, and this session is in ${mode ?? "none it knows"}`;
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

const isSelection = (outcome: unknown) =>
  typeof outcome === "object" && outcome !== null && (outcome as { outcome?: unknown }).outcome !== "cancelled";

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
    private readonly sessions: AgentSessions,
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
    let why = refusal(message, this.rules, this.sessions);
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
      this.sessions.heard(sent as object);
      // Written anew, so the agent reads exactly what was checked.
      if (!this.stdin.write(`${JSON.stringify(sent)}\n`))
        await Promise.race([once(this.stdin, "drain"), once(this.stdin, "close")]);
      return;
    }
    console.error(`refused from the server: ${why}`);
    const { id, method } = (message ?? {}) as { id?: unknown; method?: unknown };
    // The agent is still waiting for its answer: it gets none it could go on with.
    if (id !== undefined && method === undefined)
      return void this.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } })}\n`,
      );
    // Only a request takes an answer.
    if (id !== undefined && method !== undefined)
      this.answer(Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: why } })}\n`));
  }
}
