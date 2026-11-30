import { type AgentCliStatus, HostList, RoleList, RUNNABLE_AGENT_CLI, SpaceDefaults } from "@meatspace/shared";
import { cliName, lastFound, useAgentClis } from "../agentClis";
import { api } from "../api";
import { type Option, withValue } from "../ui/Field";

/** What the new-space form and space settings offer: the hosts, the roles that load, and the defaults the form preselects. */
export type NewSpaceChoices = {
  hosts: Option[];
  roles: Option[];
  /** The default role, if one is set. */
  defaultRole?: string;
  defaultCli: string;
};

const json = async (path: string) => (await api(path)).json();

export async function loadChoices(): Promise<NewSpaceChoices> {
  const [hosts, roles, defaults] = await Promise.all(
    ["/api/agents/hosts", "/api/roles", "/api/settings/space-defaults"].map(json),
  );
  const loaded = RoleList.parse(roles).flatMap((r) => ("error" in r ? [] : [r]));
  return {
    hosts: HostList.parse(hosts).map((h) => ({ value: h, label: h })),
    roles: loaded.map((r) => ({ value: r.id, label: r.name })),
    defaultRole: loaded.find((r) => r.default)?.id,
    defaultCli: SpaceDefaults.parse(defaults).agentCli,
  };
}

/** A found agent CLI; one that isn't logged in, or that Meatspace can't run yet, can't be picked. */
function cliOption({ id, status }: AgentCliStatus): Option {
  if (status === "not-logged-in") return { value: id, label: `${cliName(id)} · not logged in`, disabled: true };
  if (id !== RUNNABLE_AGENT_CLI) return { value: id, label: `${cliName(id)} · not supported yet`, disabled: true };
  return { value: id, label: cliName(id) };
}

/**
 * The Agent field's options: the agent CLIs found on this machine, with `value` kept (not pickable
 * again) when it isn't one of them. Until they're found, or if finding them fails, it's `value`
 * alone, which leaves the space's agent CLI as it is.
 */
export function useAgentOptions(value: string): Option[] {
  const list = useAgentClis().list ?? lastFound;
  const found = (list ?? []).filter((c) => c.status !== "not-found").map(cliOption);
  return withValue(found, value, { label: cliName(value), ...(list && { disabled: true }) });
}
