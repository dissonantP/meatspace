import {
  type AgentSession,
  AgentsAcross,
  type CreateSpaceRequest,
  HOME_SPACE_ID,
  type HostInfo,
} from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AgentManager } from "../agents/manager";
import { hostOf, isMeatspaceHost } from "../agents/off-machine";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
import type { MachineLevels } from "../machines/levels";
import { editSettings, loadSettings } from "../settings";
import type { SpaceStore } from "./store";

/** settings.json's `agentsAcrossMachines`, read on every call so a change applies at once. */
export class AgentsAcrossSetting {
  constructor(private readonly configDir: string) {}

  get(): AgentsAcross {
    return loadSettings(this.configDir).agentsAcrossMachines;
  }

  set(from: AgentsAcross): AgentsAcross {
    editSettings(this.configDir, (raw) => {
      raw.agentsAcrossMachines = from;
    });
    return this.get();
  }
}

/** /api/settings/agents-across-machines (Admin › Ephemeral environments). Changing it is the user's. */
export const agentsAcrossRoutes = (setting: AgentsAcrossSetting) =>
  new Hono()
    .get("/", (c) => c.json({ from: setting.get() }))
    .put("/", usersOnly, withBody(z.object({ from: AgentsAcross })), (c) =>
      c.json({ from: setting.set(c.var.body.from) }),
    );

const SETTING =
  'the user\'s setting "Agents on the main machine can create agents on other machines" (Admin › Ephemeral environments)';

/** What an agent may say of a space it makes across machines. A new setting is refused until it's listed here. */
const FIELDS = new Set(["host", "folder", "description", "preamble", "role", "agentCli"]);

type Deps = {
  spaces: SpaceStore;
  agents: Pick<AgentManager, "get" | "ofSpace" | "hostInfo">;
  /** The user's setting. */
  setting: () => AgentsAcross;
  levels: MachineLevels;
};

/**
 * What agents may do across machines beside sending messages, as far as the user's setting allows it: make a space,
 * start its first agent, and delete it again. "Across machines" is whatever touches one that's neither Meatspace's nor
 * the agent's own. Only trusted agents may: those on Meatspace's machine and on the ones with full access (see
 * MachineLevels); for any other, all of it is refused, on its own machine too. The API's gate (agent-api/own-machine.ts)
 * and the tools all ask here. Each answer is why not, or undefined if it may or nothing is across machines.
 */
export class AcrossMachines {
  constructor(private readonly deps: Deps) {}

  /** The machines `caller` can make spaces on, with the folders it may name there, and why others are left out. */
  hosts(caller: AgentSession) {
    const own = hostOf(caller);
    const all = this.deps.agents.hostInfo();
    const hosts = all.filter((h: HostInfo) => !this.closed(caller, h.name));
    const left = all.map((h) => this.closed(caller, h.name)).find((why) => why);
    return {
      ...(left && { note: `Not every machine is listed: ${left}.` }),
      hosts: hosts.map(({ name, roots, connected, asleep }) => ({
        host: name,
        ...(name === own && { yours: true }),
        ...(isMeatspaceHost(name) && { runsMeatspace: true }),
        folders: roots,
        connected,
        // Not out of reach: what's done there wakes it.
        ...(asleep && { asleep }),
      })),
    };
  }

  /** Why `caller` can't make this space, if its machine or another being touched is why. */
  notCreate(caller: AgentSession | undefined, req: CreateSpaceRequest): string | undefined {
    const { spaces, levels } = this.deps;
    const no = levels.notApi(caller);
    if (no) return no;
    const parent = req.parentId ?? HOME_SPACE_ID;
    // The route says there's no such space.
    if (!spaces.has(parent)) return undefined;
    const host = hostOf(spaces.withDefaults(req).settings ?? {});
    if (levels.mayActOn(caller, host)) return undefined;
    const own = this.ownSpace(caller);
    if (!own) return "you aren't a space's agent";
    const closed = this.closed(caller, host);
    if (closed) return `you can't make this space: ${closed}`;
    if (!spaces.subtree(own).has(parent))
      return `space ${parent} isn't yours or below yours, so you can't make spaces in it on another machine`;
    const extra = Object.entries(req.settings ?? {}).find(([k, v]) => v !== undefined && !FIELDS.has(k));
    return extra && `you can't set ${extra[0]} on a space you make across machines`;
  }

  /** Why `caller` can't start the first agent of space `id`, if its machine or the space's is why. */
  notStart(caller: AgentSession, id: string): string | undefined {
    const { spaces, levels } = this.deps;
    const what = `space ${id} has no agent yet, and you can't start one`;
    const no = levels.notApi(caller);
    if (no) return `${what}: ${no}. Only the user can start it`;
    if (this.mayActOn(caller, id)) return undefined;
    const closed = this.closed(caller, hostOf(spaces.get(id).settings));
    if (closed) return `${what} on another machine: ${closed}, so only the user can start it`;
    const own = this.ownSpace(caller);
    if (!own || !spaces.subtree(own).has(id) || !this.madeBy(own, id))
      return `${what} on another machine: neither you nor a space you made made it, so only the user can start it`;
    return undefined;
  }

  /** Why `caller` can't delete space `id` with everything under it, some of it across machines. */
  notDelete(caller: AgentSession | undefined, id: string, files: boolean): string | undefined {
    const { spaces, agents } = this.deps;
    const own = this.ownSpace(caller);
    if (!own || id === own || !spaces.subtree(own).has(id))
      return `space ${id} isn't below yours, so you can't delete it`;
    const others = [...spaces.subtree(id)].filter((s) => !this.mayActOn(caller, s));
    const notMade = others.find((s) => !this.madeBy(own, s));
    if (notMade)
      return `space ${notMade} is on another machine than you or Meatspace, and neither you nor a space you made made it: only the user can delete it`;
    for (const s of others) {
      // Its agent can still be on the machine the space was on before.
      const host = hostOf(spaces.get(s).settings);
      const agent = agents.ofSpace(s);
      const no = this.closed(caller, host) ?? this.closed(caller, agent ? hostOf(agent) : host);
      if (no) return `you can't delete space ${id}: ${no}, so only the user can`;
    }
    if (files) return "you can't delete files across machines: leave out `files`";
    return undefined;
  }

  private mayActOn(caller: AgentSession | undefined, id: string) {
    const { spaces, agents, levels } = this.deps;
    return levels.mayActOnSpace(caller, spaces, agents, id);
  }

  /** Whether the space `own`, or one it made (and so on), made space `id`. */
  private madeBy(own: string, id: string): boolean {
    const { spaces } = this.deps;
    const by = spaces.has(id) ? spaces.get(id).createdBy : undefined;
    return by !== undefined && (by === own || this.madeBy(own, by));
  }

  /** Why `caller` can't make agents on `host` (Meatspace's own without one). */
  private closed(caller: AgentSession | undefined, host: string): string | undefined {
    const { levels, setting } = this.deps;
    if (levels.mayActOn(caller, host)) return undefined;
    return levels.notApi(caller) ?? (setting() === "off" ? `${SETTING} is off` : undefined);
  }

  private ownSpace(caller?: AgentSession) {
    const id = caller?.spaceId;
    return id && this.deps.spaces.has(id) ? id : undefined;
  }
}
