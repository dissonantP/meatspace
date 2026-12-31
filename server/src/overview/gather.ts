import { type AgentCliStatus, DEFAULT_AGENT_CLI, type MachineInfo } from "@meatspace/shared";
import type { AgentManager } from "../agents/manager";
import { hostOf, isMeatspaceHost, meatspaceHost } from "../agents/off-machine";
import type { BackgroundWork } from "../background/machine";
import type { AccountWatch } from "../claude-accounts/watch";
import type { Environments } from "../environments/admin";
import type { LinkRequests } from "../linked/requests";
import type { Taking } from "../linked/taking";
import type { Machines } from "../machines/machines";
import type { SharedSync } from "../machines/shared-sync";
import type { NotificationStore } from "../notify/store";
import type { RoleStore } from "../roles/store";
import type { SpaceDefaultsSetting } from "../spaces/defaults";
import type { Updates } from "../updates/updates";
import type { Facts, MachineFacts } from "./facts";

/** Where the list's facts come from; a part left out has nothing to say. */
export type Sources = {
  agents: Pick<AgentManager, "list" | "hostInfo">;
  roles: Pick<RoleStore, "list">;
  spaceDefaults?: SpaceDefaultsSetting | undefined;
  machines?: Pick<Machines, "releaseOf" | "prefixOf"> | undefined;
  /** The machines as Admin shows them. */
  infos: () => MachineInfo[];
  shared?: SharedSync | undefined;
  taking?: Pick<Taking, "waiting"> | undefined;
  linkRequests?: Pick<LinkRequests, "list"> | undefined;
  /** Whether the user keeps the machine's Claude account its own. */
  ownAccount: (name: string) => boolean;
  clis?: (() => AgentCliStatus[] | undefined) | undefined;
  accountWatch?: AccountWatch | undefined;
  notifications?: Pick<NotificationStore, "settings"> | undefined;
  background?: BackgroundWork | undefined;
  environments?: Pick<Environments, "list"> | undefined;
  updates?: Pick<Updates, "info"> | undefined;
};

/** How long what another machine says of its login is waited for. */
const ASKED_MS = 2000;

async function backgroundFacts(background: BackgroundWork | undefined): Promise<Facts["background"]> {
  if (!background) return undefined;
  const host = background.host();
  let problem = background.problem();
  if (!problem && !isMeatspaceHost(host)) {
    const late = new Promise<undefined>((done) => setTimeout(() => done(undefined), ASKED_MS).unref());
    problem = (await Promise.race([background.status(), late]))?.problem;
  }
  return { host, problem };
}

function machineFacts(sources: Sources, info: MachineInfo): MachineFacts {
  const { name, needs, connected, updateAvailable, sharedCode, shared: state } = info;
  const sharing = sources.shared?.sharing;
  // Only what it kept needs telling apart from what it's sent, which takes reading the files.
  const release = sources.machines?.releaseOf(name);
  const differs = state?.kept?.length || state?.left?.length;
  const sent = differs ? sharing?.setFor(name, !!sharedCode, release).set.files : undefined;
  return {
    info,
    release,
    updatable: !!sources.machines?.prefixOf(name) && (needs === "update" || (connected && !!updateAvailable)),
    ownAccount: sources.ownAccount(name),
    sent: new Set(sent?.map((f) => f.path)),
  };
}

export async function gather(sources: Sources): Promise<Facts> {
  const { agents, shared, accountWatch } = sources;
  const here = meatspaceHost();
  const infos = sources.infos();
  // With nowhere to send anything, nothing is read.
  const listed = infos.length ? shared?.sharing.list() : undefined;
  const sessions = agents.list();
  const usedClis = new Set<string>([sources.spaceDefaults?.get().agentCli ?? DEFAULT_AGENT_CLI]);
  for (const s of sessions) if (hostOf(s) === here) usedClis.add(s.cli ?? DEFAULT_AGENT_CLI);
  const waiting = new Map(
    sessions
      .filter((s) => s.loginRequired)
      .map((s) => {
        const at = { host: hostOf(s), cli: s.cli ?? DEFAULT_AGENT_CLI };
        return [`${at.cli}:${at.host}`, at];
      }),
  );
  return {
    here,
    machines: infos.map((info) => machineFacts(sources, info)),
    items: listed?.items ?? [],
    taken: sources.taking?.waiting() ?? [],
    linkRequests: sources.linkRequests?.list() ?? [],
    left: listed?.left ?? [],
    clis: sources.clis?.(),
    usedClis,
    waiting: [...waiting.values()],
    account: accountWatch?.liveAccount(here),
    notifications: sources.notifications?.settings(),
    background: await backgroundFacts(sources.background),
    update: await sources.updates?.info(),
    environments: sources.environments?.list().environments ?? [],
    brokenRoles: sources.roles.list().flatMap((r) => ("error" in r ? [{ id: r.id, error: r.error }] : [])),
    plainHosts: agents.hostInfo().flatMap((h) => (!h.client && !isMeatspaceHost(h.name) ? [h.name] : [])),
    now: Date.now(),
  };
}
