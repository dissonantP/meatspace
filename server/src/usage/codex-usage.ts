import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { Usage, UsageLimit } from "@meatspace/shared";
import { z } from "zod";
import { codexEnv } from "../agents/cli/codex";

const Window = z
  .object({ usedPercent: z.number(), windowDurationMins: z.number().nullish(), resetsAt: z.number().nullish() })
  .nullish();
const Reply = z.object({
  id: z.literal(2),
  result: z.object({ rateLimits: z.object({ primary: Window, secondary: Window }) }).optional(),
  error: z.object({ message: z.string() }).optional(),
});

/** The bundled Codex's app server, which answers about the plan's limits without a model being asked anything. */
const appServer = () => {
  const pkg = createRequire(import.meta.url).resolve("@openai/codex/package.json");
  return [process.execPath, join(dirname(pkg), "bin", "codex.js"), "app-server"];
};

/**
 * Reads the ChatGPT plan's usage with Codex's `account/rateLimits/read`, as Meatspace's Codex (its folder,
 * `home`); rejects if it can't within `timeoutMs`. Unverified against a real login: the shapes are from Codex
 * 0.180's source and the ACP adapter.
 */
export function readCodexUsage(home: string, command = appServer(), timeoutMs = 30_000): Promise<Usage> {
  return new Promise((resolve, reject) => {
    const [bin, ...args] = command as [string, ...string[]];
    const child = spawn(bin, args, { cwd: home, env: codexEnv(process.env, home), stdio: ["pipe", "pipe", "ignore"] });
    const timer = setTimeout(() => finish(new Error(`Codex gave no usage within ${timeoutMs / 1000}s`)), timeoutMs);
    const finish = (result: Usage | Error) => {
      clearTimeout(timer);
      child.kill();
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.on("error", (e) => finish(new Error(`can't run Codex: ${e.message}`)));
    child.on("close", (code) => finish(new Error(`Codex exited (${code}) without usage`)));
    child.stdin.on("error", () => undefined);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = safeJson(line) as { id?: unknown } | undefined;
      if (message?.id === 1) {
        send({ method: "initialized" });
        send({ id: 2, method: "account/rateLimits/read" });
        return;
      }
      const reply = Reply.safeParse(message);
      if (!reply.success) return;
      const { result, error } = reply.data;
      finish(result ? toUsage(result.rateLimits) : new Error(`Codex: ${error?.message ?? "no usage"}`));
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "meatspace", version: "0" } } });
  });
}

/** Each window as the limit of its length: a day or less is the short one, anything longer the weekly. */
function toUsage(limits: { primary?: z.infer<typeof Window>; secondary?: z.infer<typeof Window> }): Usage {
  const usage: Usage = {};
  for (const [window, fallback] of [
    [limits.primary, "fiveHour"],
    [limits.secondary, "weekly"],
  ] as const) {
    if (!window) continue;
    const minutes = window.windowDurationMins;
    const limit: UsageLimit = {
      percent: window.usedPercent,
      ...(window.resetsAt ? { resetsAt: new Date(window.resetsAt * 1000).toISOString() } : {}),
    };
    usage[minutes ? (minutes <= 24 * 60 ? "fiveHour" : "weekly") : fallback] = limit;
  }
  return usage;
}

const safeJson = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};
