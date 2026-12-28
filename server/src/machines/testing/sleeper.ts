import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeAgentCommand } from "../../agents/testing/fake";
import { runHolder } from "../../agents/testing/holder";
import { ClaudeSession } from "../../client/agent-rules";
import { agentsApart } from "../../client/agents";
import { saveClientConfig } from "../../client/config";
import { run } from "../../client/run";
import { fakeBox } from "./box";

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), name)));

/** A client with the folder `dir`, and what runs its agents (the fake one), as a process group of their own. */
export function startClient(dir: string, stdio: "inherit" | "ignore" = "ignore") {
  const [work, agent, holder] = [temp("sleeper-work-"), temp("sleeper-agent-"), temp("sleeper-holder-")];
  saveClientConfig(dir, { folders: [work], terminals: false, loosestMode: "bypassPermissions" });
  const child = spawn(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), import.meta.filename, dir, work, agent, holder],
    { detached: true, stdio, env: { ...process.env, HOME: temp("sleeper-home-") } },
  );
  child.unref();
  return { group: child.pid as number, work };
}

/**
 * A machine that sleeps, for tests: its client and what runs its agents (the fake one) are a process group of their
 * own, which `freeze` stops whole and connecting continues. Run as a program, it's that group.
 */
export async function sleepingMachine() {
  const box = fakeBox();
  const { group, work } = startClient(box.dir, "inherit");
  box.wakes(group);
  return {
    ...box,
    work,
    freeze: () => process.kill(-group, "SIGSTOP"),
    /** Whether the client is stopped, as Linux says it. */
    frozen: () => readFileSync(`/proc/${group}/stat`, "utf8").split(") ")[1]?.startsWith("T") === true,
    stop: () => process.kill(-group, "SIGKILL"),
  };
}

if (process.argv[1] === import.meta.filename) {
  const [dir, work, agent, holder] = process.argv.slice(2) as [string, string, string, string];
  await runHolder(holder, () => fakeAgentCommand(agent), { needsModes: true, againMs: 100 });
  const starters = () => ({
    claude: {
      rules: { session: ClaudeSession, folders: () => [work], loosestMode: () => "bypassPermissions" as const },
    },
  });
  await run(dir, {
    log: () => undefined,
    signal: new AbortController().signal,
    starters,
    agents: agentsApart(holder),
  });
}
