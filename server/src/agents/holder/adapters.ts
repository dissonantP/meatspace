import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { AgentCliId } from "@meatspace/shared";
import type { AgentCommand } from "./process";

/** The adapter of each agent CLI: the package `@agentclientprotocol/<name>`, whose command has the same name. */
const ADAPTERS: Record<AgentCliId, string> = { claude: "claude-agent-acp", codex: "codex-acp" };

/** How an adapter's environment differs from that of the program that starts it. */
export type EnvChange = {
  /** Variables whose names start with one of these are left out. */
  without: string[];
  /** Set after that. */
  set: Record<string, string>;
};

/**
 * The pinned adapter of `cli`, run with this Node. It brings its own CLI and uses the local login.
 * It's named "meatspace-agent" (at most 15 characters): one adapter runs every session of its CLI, so tools like
 * earlyoom have to tell it from any other "node-MainThread". Set from inside, as node names its main thread itself,
 * over --title's.
 */
export function adapterCommand(cli: AgentCliId, env?: EnvChange): AgentCommand {
  const require = createRequire(import.meta.url);
  const name = ADAPTERS[cli];
  const manifest = require.resolve(`@agentclientprotocol/${name}/package.json`);
  const bin = (require(manifest) as { bin: Record<string, string> }).bin[name];
  if (!bin) throw new Error(`${name} has no ${name} bin`);
  return {
    command: process.execPath,
    args: ["--import", 'data:text/javascript,process.title="meatspace-agent"', join(dirname(manifest), bin)],
    ...(env && { env: changed(process.env, env) }),
  };
}

export function changed(env: NodeJS.ProcessEnv, { without, set }: EnvChange): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([name]) => !without.some((start) => name.startsWith(start)));
  return { ...Object.fromEntries(kept), ...set };
}
