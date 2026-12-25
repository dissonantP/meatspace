import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { codexEnv } from "./codex";

/** Everything that would let a run do more than write text: the log it's given is data from other agents. */
const NO_TOOLS = [
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "hooks",
  "multi_agent",
  "goals",
  "image_generation",
  "browser_use",
  "computer_use",
  "view_image",
];

/**
 * Headless `codex exec` with Meatspace's Codex (its own folder, `home`; see ./codex-home.ts): the prompt on
 * stdin, the reply alone on stdout. No shell and no tool that reads or writes anything.
 * Refused unless the login is ChatGPT's.
 */
export async function codexExec(home: string): Promise<{ command: string[]; env: NodeJS.ProcessEnv }> {
  const require = createRequire(import.meta.url);
  const pkg = require.resolve("@openai/codex/package.json");
  const bin = [process.execPath, join(dirname(pkg), "bin", "codex.js")] as const;
  const env = codexEnv(process.env, home);
  const status = await promisify(execFile)(bin[0], [bin[1], "login", "status"], { env, timeout: 30_000 }).catch(
    (e) => e,
  );
  if (!`${status.stdout}${status.stderr}`.includes("ChatGPT"))
    throw new Error("Codex isn't logged in with ChatGPT: Meatspace doesn't run it on an API key");
  const command = [
    ...bin,
    "exec",
    "--ephemeral",
    "--ignore-rules",
    "--skip-git-repo-check",
    "--no-subagents",
    "--web-search",
    "disabled",
    "--color",
    "never",
    "-c",
    'approval_policy="never"',
    ...NO_TOOLS.flatMap((feature) => ["--disable", feature]),
  ];
  return { command, env };
}
