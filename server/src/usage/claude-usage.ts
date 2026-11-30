import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Usage, UsageLimit } from "@meatspace/shared";
import { z } from "zod";

/**
 * The Claude CLI in headless stream-json mode, asked for the plan's usage with its `get_usage`
 * control request (what its own /usage shows). It spends no tokens: nothing is sent to a model.
 */
export const CLAUDE_USAGE_COMMAND = [
  "claude",
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--no-session-persistence",
  "--strict-mcp-config",
  "--setting-sources",
  "",
];

const Window = z.object({ utilization: z.number().nullable(), resets_at: z.string().nullable() }).nullish();
const Reply = z.object({
  type: z.literal("control_response"),
  response: z.object({
    request_id: z.literal("usage"),
    response: z.object({
      rate_limits: z.object({ five_hour: Window, seven_day: Window }).nullable(),
    }),
  }),
});

/** Reads the plan's usage by running `command` in `cwd`; rejects if it can't within `timeoutMs`. */
export function readClaudeUsage(command: string[], cwd: string, timeoutMs = 30_000): Promise<Usage> {
  return new Promise((resolve, reject) => {
    const [bin, ...args] = command as [string, ...string[]];
    const child = spawn(bin, args, { cwd, stdio: ["pipe", "pipe", "ignore"] });
    const timer = setTimeout(() => finish(new Error(`${bin} gave no usage within ${timeoutMs / 1000}s`)), timeoutMs);
    const finish = (result: Usage | Error) => {
      clearTimeout(timer);
      child.kill();
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    child.on("error", (e) => finish(new Error(`can't run ${bin}: ${e.message}`)));
    child.on("close", (code) => finish(new Error(`${bin} exited (${code}) without usage`)));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const reply = Reply.safeParse(safeJson(line));
      if (reply.success) finish(toUsage(reply.data.response.response.rate_limits));
    });
    child.stdin.on("error", () => undefined);
    child.stdin.write(
      `${JSON.stringify({ type: "control_request", request_id: "usage", request: { subtype: "get_usage", skip_behaviors: true } })}\n`,
    );
  });
}

type Limits = z.infer<typeof Reply>["response"]["response"]["rate_limits"];

/** Each limit that applies (has a utilization), as a percent and reset time. */
function toUsage(limits: Limits): Usage {
  const limit = (w: z.infer<typeof Window>): UsageLimit | undefined =>
    w && w.utilization !== null
      ? { percent: w.utilization, ...(w.resets_at ? { resetsAt: new Date(w.resets_at).toISOString() } : {}) }
      : undefined;
  const fiveHour = limit(limits?.five_hour);
  const weekly = limit(limits?.seven_day);
  return { ...(fiveHour ? { fiveHour } : {}), ...(weekly ? { weekly } : {}) };
}

const safeJson = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};
