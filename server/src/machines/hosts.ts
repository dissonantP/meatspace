import { z } from "zod";
import type { AgentCli } from "../agents/cli/cli";
import { codexCli } from "../agents/cli/codex";
import { clientMachine } from "../agents/cli/codex-machine";
import { limitedTo } from "../agents/cli/loosest";
import {
  type AgentsApart,
  type AnyHostSettings,
  type Machine,
  type MachineHostSettings,
  machineHost,
  remoteHost,
} from "../agents/hosts";
import type { AgentManager } from "../agents/manager";
import { MachineAgent } from "./machine-agent";
import { MachineHolder } from "./machine-holder";
import type { Machines } from "./machines";
import { machineRecords, machineWork } from "./work";

/** The machine as the agents use it. */
const machineOf = (
  machines: Machines,
  name: string,
  codex: AgentCli | undefined,
  holder: AgentsApart | undefined,
): Machine => ({
  codex,
  holder,
  limited: (cli) => limitedTo(cli, () => machines.loosestMode(name)),
  work: machineWork(machines, name),
  records: machineRecords(machines, name),
  connected: () => machines.connected(name),
  asleep: () => machines.asleep(name),
  wake: () => machines.wake(name),
  error: () => machines.error(name),
  spawn: (cli) => new MachineAgent(machines, name, cli),
  async attach(spaceId, file, body) {
    const at = `/attachments/${spaceId}?name=${encodeURIComponent(file)}`;
    return (await machines.ask(name, at, z.object({ path: z.string() }), { method: "POST", body })).path;
  },
});

/**
 * Keeps the hosts agents run on as `settings` has them: one with a client is connected to and stays so, any other is
 * reached by its command. Returns what sets a host to how its settings are now, for when they change; one that isn't in
 * them any more is let go.
 */
export function useHosts(
  machines: Machines,
  agents: AgentManager,
  {
    settings,
    codexInstructions = () => "",
    onChange = () => undefined,
    inUse = async () => false,
  }: {
    settings: () => Record<string, AnyHostSettings>;
    /** What a Codex session is told about Meatspace. */
    codexInstructions?: () => string;
    onChange?: () => void;
    /** Whether anything but its agents goes on on a machine, which keeps it from being let go. */
    inUse?: (name: string) => Promise<boolean>;
  },
): (name: string) => void {
  /** What runs the agents of each machine whose client keeps them for the next server, the same one for as long as it does. */
  const holders = new Map<string, AgentsApart>();
  const holderOf = (name: string) => {
    if (!machines.holdsAgents(name)) holders.delete(name);
    else if (!holders.has(name)) holders.set(name, new MachineHolder(machines, name));
    return holders.get(name);
  };
  const setMachine = (name: string, host: MachineHostSettings) => {
    const there = machines.codex(name);
    const codex = there && codexCli(clientMachine(there), codexInstructions);
    agents.setHost(name, machineHost(machineOf(machines, name, codex, holderOf(name)), machines.folders(name), host));
  };
  /** As last applied: what's in the file by now may be halfway through an edit. */
  const applied = new Map<string, AnyHostSettings | undefined>();
  const apply = (name: string) => {
    const host = settings()[name];
    applied.set(name, host);
    if (host?.client) setMachine(name, host);
    else if (host) agents.setHost(name, remoteHost(host));
    // One that's added again later is another.
    if (!host?.client) holders.delete(name);
    machines.set(name, host?.client ? host.prefix : undefined, host?.client ? host : {});
  };
  machines.on("change", (name) => {
    const host = applied.get(name);
    if (!host?.client || !machines.has(name)) return;
    setMachine(name, host);
    agents
      .machineChanged(name)
      .catch((e) => console.error(`machine ${name}:`, e.message))
      .finally(onChange);
  });
  machines.idle = async (name) => {
    if (agents.busyOn(name) || (await inUse(name))) return undefined;
    await agents.sleepAllOn(name);
    return () => !agents.busyOn(name);
  };
  for (const name of Object.keys(settings())) apply(name);
  return apply;
}
