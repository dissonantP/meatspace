import { z } from "zod";
import type { AgentCli } from "../agents/cli/cli";
import { codexCli } from "../agents/cli/codex";
import { clientMachine } from "../agents/cli/codex-machine";
import { limitedTo } from "../agents/cli/loosest";
import { type Machine, machineHost, type RemoteHostSettings, remoteHost } from "../agents/hosts";
import { type AgentManager, ConflictError, NotFoundError } from "../agents/manager";
import { MachineAgent } from "./machine-agent";
import type { Machines } from "./machines";
import { machineRecords, machineWork } from "./work";

/** The machine as the agents use it. */
const machineOf = (machines: Machines, name: string, codex: AgentCli | undefined): Machine => ({
  codex,
  limited: (cli) => limitedTo(cli, () => machines.loosestMode(name)),
  work: machineWork(machines, name),
  records: machineRecords(machines, name),
  connected: () => machines.connected(name),
  spawn: (cli) => new MachineAgent(machines, name, cli),
  async attach(spaceId, file, body) {
    const at = `/attachments/${spaceId}?name=${encodeURIComponent(file)}`;
    return (await machines.ask(name, at, z.object({ path: z.string() }), { method: "POST", body })).path;
  },
});

/**
 * Makes each machine that has a client one of the hosts agents run on, now and as machines come and go. One that's
 * also set up over SSH runs its agents through its client while it's paired, and over SSH again once it isn't. Returns
 * what sets a host to how it's reached now, for when its settings change; false if no machine or SSH host has the name.
 */
export function useMachines(
  machines: Machines,
  agents: AgentManager,
  {
    ssh = () => ({}),
    codexInstructions = () => "",
    onChange = () => undefined,
  }: {
    /** The hosts set up over SSH, as they are now. */
    ssh?: () => Record<string, RemoteHostSettings>;
    /** What a Codex session is told about Meatspace. */
    codexInstructions?: () => string;
    onChange?: () => void;
  } = {},
): (name: string) => boolean {
  const apply = (name: string) => {
    const info = machines.list().find((m) => m.name === name);
    const over = ssh()[name];
    if (info && (info.paired || !over)) {
      const there = machines.codex(name);
      const codex = there && codexCli(clientMachine(there), codexInstructions);
      agents.setHost(name, machineHost(machineOf(machines, name, codex), info.folders ?? [], over));
    } else if (over) agents.setHost(name, remoteHost(over));
    else return false;
    return true;
  };
  const update = (name: string) => {
    if (!apply(name)) {
      try {
        agents.removeHost(name);
      } catch (e) {
        // Its sessions are still listed, so it stays, offline; or it never connected, so it wasn't there.
        if (!(e instanceof ConflictError || e instanceof NotFoundError)) throw e;
      }
    }
  };
  for (const { name } of machines.list()) update(name);
  machines.on("change", (name) => {
    update(name);
    if (!machines.has(name)) return;
    agents
      .machineChanged(name)
      .catch((e) => console.error(`machine ${name}:`, e.message))
      .finally(onChange);
  });
  return apply;
}
