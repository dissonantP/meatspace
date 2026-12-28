import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoosestMode } from "@meatspace/shared";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { ActivityLog } from "../../activity/log";
import { spawnAgent } from "../../agents/holder/process";
import { HostAdmin } from "../../agents/host-admin";
import type { AnyHostSettings } from "../../agents/hosts";
import { type AgentEvent, AgentManager } from "../../agents/manager";
import { Registry } from "../../agents/registry";
import { fakeAgentCommand } from "../../agents/testing/fake";
import { runHolder } from "../../agents/testing/holder";
import { ClaudeSession } from "../../client/agent-rules";
import { type AgentStarters, AgentsInHere, agentsApart } from "../../client/agents";
import { saveClientConfig } from "../../client/config";
import { run } from "../../client/run";
import { RoleStore } from "../../roles/store";
import { loadSettings } from "../../settings";
import { useHosts } from "../hosts";
import { chatOnly } from "../levels";
import { Machines } from "../machines";
import { fakeBox } from "./box";
import { runOldClient } from "./old-client";

// A server and a client in one process, over a real connection, with the fake agent on the client.

export const waitFor = <T>(check: () => T) => vi.waitFor(check, { timeout: 12_000, interval: 20 });
export const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "machine-sessions-")));
export const cleanups: (() => unknown)[] = [];
beforeEach(() => vi.stubEnv("HOME", temp()));
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  vi.unstubAllEnvs();
});

/** A server; one with the folder of another goes on with what that left. */
export async function startServer(
  dir = temp(),
  hosts?: Record<string, AnyHostSettings>,
  /** Done while it starts, before it goes on with what the server before it left. */
  before?: (starting: { agents: AgentManager; machines: Machines }) => Promise<void>,
  /** For a machine that may sleep: how soon it's let go, and how long it has to wake. */
  timing?: { quietMs: number; wakeMs: number },
) {
  const settings = join(dir, "settings.json");
  if (hosts) writeFileSync(settings, JSON.stringify({ hosts }));
  const activity = new ActivityLog(dir);
  const events: AgentEvent[] = [];
  const agents = new AgentManager({
    registry: new Registry(dir),
    roles: new RoleStore(join(dir, "claude", "agents"), dir),
    roots: [dir],
    command: fakeAgentCommand(dir),
    record: activity.record,
    handling: activity.handling,
    messageOpen: activity.messageOpen,
    history: (id) => activity.events(id),
    resumeAfterLimit: () => true,
  });
  agents.on((e) => void events.push(e));
  const machines = new Machines(dir, undefined, timing);
  const apply = useHosts(machines, agents, { settings: () => loadSettings(dir).hosts });
  const admin = new HostAdmin(
    dir,
    agents,
    chatOnly(),
    () => false,
    undefined,
    apply,
    (host) => machines.tryNow(host),
  );
  await before?.({ agents, machines });
  await agents.goOn();
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await agents.close();
    await machines.close();
  };
  cleanups.push(stop);
  const chat = async (id: string, text: string, reply = `echo: ${text}`) => {
    await agents.prompt(id, text);
    await waitFor(() => expect(agents.lastMessage(id)).toBe(reply));
    await waitFor(() => expect(agents.get(id)?.state).toBe("idle"));
  };
  const up = () => waitFor(() => expect(agents.hostInfo().find((h) => h.name === "box")?.connected).toBe(true));
  /** The machine went: it's there again, without the while that's waited between tries. */
  const back = async () => {
    await waitFor(() => expect(machines.connected("box")).toBe(false));
    await waitFor(() => {
      // Asked before it waits, it does nothing.
      void machines.tryNow("box");
      expect(machines.connected("box")).toBe(true);
    });
    await up();
  };
  return { dir, agents, activity, machines, events, admin, stop, chat, up, back };
}
export type Server = Awaited<ReturnType<typeof startServer>>;

/** The other machine: its folder for work, its agent's transcripts, and its client. */
export function machine(server: Server, loosestMode: LoosestMode = "bypassPermissions", terminals = false) {
  const box = fakeBox();
  const dirs = { config: box.dir, work: temp(), agent: temp() };
  saveClientConfig(dirs.config, { folders: [dirs.work], terminals, loosestMode });
  const starters = (): AgentStarters => ({
    claude: {
      rules: { session: ClaudeSession, folders: () => [dirs.work], loosestMode: () => loosestMode },
    },
  });
  const command = () => fakeAgentCommand(dirs.agent);
  /** `holder`: what runs its agents is a process of its own, there (see `holderOn`), and not its client. */
  const start = (holder?: { folder: string; next?: string; tryForMs?: number }) => {
    const agents = holder
      ? agentsApart(holder.folder, holder.next, holder.tryForMs)
      : new AgentsInHere(() => spawnAgent(command()));
    return starts((signal) => run(dirs.config, { log: () => undefined, signal, starters, agents }));
  };
  /** Its client is of the last release that the server is the ACP client of. */
  const startOld = () => starts((signal) => runOldClient(dirs.config, { signal, starters: { claude: command } }));
  const starts = (client: (signal: AbortSignal) => Promise<void>) => {
    const stop = new AbortController();
    const running = client(stop.signal);
    const end = async () => {
      stop.abort();
      await running;
    };
    cleanups.push(end);
    return end;
  };
  server.admin.save("box", { client: true, prefix: box.prefix });
  return { ...dirs, prefix: box.prefix, unplug: box.unplug, start, startOld };
}

/** What runs the machine's agents, apart from its client. */
export async function holderOn(box: { agent: string }, packages?: () => string) {
  const folder = temp();
  const command = () => fakeAgentCommand(box.agent);
  const holder = await runHolder(folder, command, { needsModes: true, againMs: 100, ...(packages && { packages }) });
  cleanups.push(holder.stop);
  return { ...holder, folder };
}
