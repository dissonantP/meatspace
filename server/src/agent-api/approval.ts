import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AgentManager } from "../agents/manager";
import { callerMode } from "../agents/modes";
import { approved } from "../chain/tool-calls";
import { waitingForUser } from "./time-limit";

/** Modes in which an agent's commands go through without asking. */
const UNASKED_MODES = new Set(["auto", "bypassPermissions"]);

/** Commands an agent's request would save, as the user is asked about them: what it is, and each exact command. */
export type CommandChange = { title: string; commands: string[] };

/** Asks the user whether agent session `id` may save `change`; true if they allow it. */
export type Approve = (id: string, change: CommandChange) => Promise<boolean>;

/**
 * Asks on the session's permission card, as for its agent's own tool calls, unless the session runs in a mode
 * that doesn't ask (auto, bypass).
 */
export const askOnPermissionCard =
  (agents: Pick<AgentManager, "get" | "askUser">, spaces?: Parameters<typeof callerMode>[1]): Approve =>
  (id, { title, commands }) => {
    if (UNASKED_MODES.has(callerMode(agents.get(id), spaces))) return Promise.resolve(true);
    const toolCall = {
      toolCallId: `app-api-${randomUUID()}`,
      title,
      kind: "execute" as const,
      status: "pending" as const,
      content: commands.map((command) => ({
        type: "content" as const,
        content: { type: "text" as const, text: codeBlock(command) },
      })),
    };
    return waitingForUser(approved((signal) => agents.askUser(id, toolCall, signal)));
  };

/** `command` as a sh code block, fenced longer than any run of backticks in it, so all of it shows as code. */
const codeBlock = (command: string) => {
  const fence = "`".repeat(Math.max(3, ...[...command.matchAll(/`+/g)].map(([run]) => run.length + 1)));
  return `${fence}sh\n${command}\n${fence}`;
};

/**
 * For an agent's request that would save a command run on a machine (`changeOf` says which, from the parsed body),
 * waits for the user's answer, and on a Deny answers 403 "denied" and saves nothing. Goes after withBody.
 */
export const commandsApproved = <B, P extends string>(
  approve: Approve,
  changeOf: (c: Context<{ Variables: { body: B } }, P>) => CommandChange | undefined,
) =>
  createMiddleware<{ Variables: { body: B } }, P>(async (c, next) => {
    const agent = c.get("agentSession");
    const change = agent && changeOf(c);
    if (change && !(await approve(agent, change))) return c.json({ error: "denied" }, 403);
    await next();
  });
