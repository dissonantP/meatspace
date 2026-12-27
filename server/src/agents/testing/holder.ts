import { spawn } from "node:child_process";
import { Holder } from "../holder/holder";
import { type AgentCommand, spawnAgent } from "../holder/process";
import { serveHolder } from "../holder/serve";

/**
 * What runs the agents, in the tests' own process but reached in `folder` as one of its own. The pid it gives is of a
 * process that can be ended in its place; it starts anew then, as its unit has it, which takes `againMs`. `packages`:
 * where the version that starts is.
 */
export async function runHolder(
  folder: string,
  command: () => AgentCommand,
  {
    needsModes = false,
    againMs = 2000,
    packages,
  }: { needsModes?: boolean; againMs?: number; packages?: () => string } = {},
) {
  let running: { holder: Holder; stop(): Promise<void> } | undefined;
  const start = async () => {
    const holder = new Holder(() => spawnAgent(command()), undefined, undefined, needsModes);
    const ends = spawn("sleep", ["600"], { stdio: "ignore" });
    const attach = holder.attach.bind(holder);
    const from = packages?.();
    holder.attach = async (...args) => ({
      ...(await attach(...args)),
      pid: ends.pid ?? 0,
      ...(from && { packages: from }),
    });
    const served = await serveHolder(holder, folder);
    const end = async () => {
      holder.end();
      await served.close();
    };
    const one = {
      holder,
      async stop() {
        if (running === one) running = undefined;
        ends.kill();
        await end();
      },
    };
    ends.once("exit", async () => {
      if (running !== one) return;
      await end();
      await new Promise((r) => setTimeout(r, againMs));
      if (running === one) await start();
    });
    running = one;
  };
  await start();
  const stop = async () => running?.stop();
  return {
    stop,
    start,
    /** Ends it and every agent, and starts it again. */
    async restart() {
      await stop();
      await start();
    },
  };
}
