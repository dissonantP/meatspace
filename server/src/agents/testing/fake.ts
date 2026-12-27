import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { ActivityLog } from "../../activity/log";
import { InboxStore } from "../../chain/inbox";
import { InstructionsStore } from "../../instructions/store";
import { RoleStore } from "../../roles/store";
import type { AgentCommand } from "../holder/process";
import { AgentManager, type AgentManagerOptions } from "../manager";
import { Registry } from "../registry";

let bundle: string | undefined;
/**
 * fake-agent.ts bundled to plain JS, once per test worker. Through tsx, every agent process spent
 * most of its startup compiling, which under load pushed tests that start several past their timeout.
 */
const fakeAgent = () => {
  if (!bundle) {
    const out = join(mkdtempSync(join(tmpdir(), "meatspace-fake-agent-")), "fake-agent.mjs");
    const entry = fileURLToPath(new URL("fake-agent.ts", import.meta.url));
    buildSync({
      entryPoints: [entry],
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: out,
      logLevel: "warning",
    });
    bundle = out;
  }
  return bundle;
};

/** Runs fake-agent.ts with its transcripts in `dir`. */
export const fakeAgentCommand = (dir: string): AgentCommand => ({
  command: process.execPath,
  args: [fakeAgent(), dir],
});

/** An agent manager, role store, inbox and activity log for tests that don't use them: nothing starts until asked. */
export function makeTestAgents(
  codex?: (dir: string) => AgentManagerOptions["codex"],
  opts: Partial<AgentManagerOptions> = {},
): {
  agents: AgentManager;
  roles: RoleStore;
  inbox: InboxStore;
  activity: ActivityLog;
  instructions: InstructionsStore;
  /** The temp folder they all live in. */
  dir: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-agents-"));
  const roles = new RoleStore(join(dir, "claude", "agents"), dir);
  const activity = new ActivityLog(dir);
  const agents = new AgentManager({
    registry: new Registry(dir),
    roles,
    roots: [dir],
    command: fakeAgentCommand(dir),
    codex: codex?.(dir),
    record: activity.record,
    handling: activity.handling,
    messageOpen: activity.messageOpen,
    history: (id) => activity.events(id),
    ...opts,
  });
  return {
    agents,
    roles,
    inbox: new InboxStore(dir),
    activity,
    // A Claude folder of its own, so tests never touch the real ~/.claude.
    instructions: new InstructionsStore(join(dir, "claude")),
    dir,
  };
}
