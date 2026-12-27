import {
  type AgentSession,
  AgentsAcross,
  type CreateSpaceRequest,
  HOME_SPACE_ID,
  type HostInfo,
  LOCAL_HOST,
} from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AgentManager } from "../agents/manager";
import { allowsAsMuch, modeFor } from "../agents/modes";
import { isRemote, RateLimit, spaceIsRemote } from "../agents/off-machine";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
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

/** /api/settings/agents-across-machines (Admin › App settings). Changing it is the user's. */
export const agentsAcrossRoutes = (setting: AgentsAcrossSetting) =>
  new Hono()
    .get("/", (c) => c.json({ from: setting.get() }))
    .put("/", usersOnly, withBody(z.object({ from: AgentsAcross })), (c) =>
      c.json({ from: setting.set(c.var.body.from) }),
    );

const SETTING = 'the user\'s setting "Agents can create agents on other machines" (Admin › App settings)';

/** What an agent may say of a space it makes across machines. A new setting is refused until it's listed here. */
const FIELDS = new Set(["host", "folder", "description", "preamble", "role", "agentCli"]);
/** An agent elsewhere says the rest in its first message, which is labelled as that machine's. */
const FIELDS_FROM_ELSEWHERE = new Set(["host", "folder", "agentCli"]);

/**
 * How many spaces one other machine's agents may have at a time, with what those agents made in turn: on that machine,
 * and on the others together, where each takes memory that isn't its own.
 */
const MOST = { own: 50, others: 5 };
/** A name from another machine is shown to every agent, so it's one short line. */
const SHORT_LINE = /^[^\p{Cc}\p{Zl}\p{Zp}]{1,80}$/u;

type Deps = {
  spaces: SpaceStore;
  agents: Pick<AgentManager, "get" | "ofSpace" | "hostInfo">;
  /** The user's setting. */
  setting: () => AgentsAcross;
};

/**
 * What agents may do across machines beside sending messages, as far as the user's setting allows it: make a space,
 * start its first agent, and delete it again. By default ("from-here") agents on Meatspace's machine may on any, and
 * those elsewhere, which are untrusted, only on their own. "Across machines" is whatever touches another machine than Meatspace's, or is
 * asked for by an agent on one. The API's gate (agent-api/own-machine.ts) and the tools all ask here. Each answer is
 * why not, or undefined if it may or nothing is across machines.
 */
export class AcrossMachines {
  /** What each other machine's agents have made and started lately: each takes memory and a folder, so fewer than messages. */
  private readonly limit = new RateLimit(10);

  constructor(private readonly deps: Deps) {}

  /** The machines `caller` can make spaces on, with the folders it may name there, and why others are left out. */
  hosts(caller: AgentSession) {
    const own = caller.host ?? LOCAL_HOST;
    const no = (name: string) => (name === LOCAL_HOST && !isRemote(caller) ? undefined : this.closed(caller, name));
    const all = this.deps.agents.hostInfo();
    const hosts = all.filter((h: HostInfo) => !no(h.name));
    const left = all.map((h) => no(h.name)).find((why) => why);
    return {
      ...(left && { note: `Not every machine is listed: ${left}.` }),
      hosts: hosts.map(({ name, roots, connected }) => ({
        host: name,
        ...(name === own && { yours: true }),
        ...(name === LOCAL_HOST && { runsMeatspace: true }),
        folders: roots,
        connected,
      })),
    };
  }

  /** Whether making a space as `req` asks is across machines: its host is another, or else its parent's is. */
  private creates(caller: AgentSession | undefined, req: CreateSpaceRequest): boolean {
    const { spaces } = this.deps;
    const parent = req.parentId ?? HOME_SPACE_ID;
    return isRemote(caller) || (spaces.has(parent) && isRemote(spaces.withDefaults(req).settings));
  }

  /** Why `caller` can't make this space across machines. Counts towards its machine's limit if it can. */
  notCreate(caller: AgentSession | undefined, req: CreateSpaceRequest): string | undefined {
    const { spaces } = this.deps;
    const parent = req.parentId ?? HOME_SPACE_ID;
    // Also for an agent here that one elsewhere made, or it could make more for it.
    const full = this.full(caller, spaces.has(parent) ? spaces.withDefaults(req).settings?.host : undefined);
    if (!this.creates(caller, req)) return full;
    const own = this.ownSpace(caller);
    if (!own) return "you aren't a space's agent";
    if (!spaces.has(parent)) return `no space ${parent}`;
    const closed = this.closed(caller, spaces.withDefaults(req).settings?.host);
    if (closed) return `you can't make this space: ${closed}`;
    if (!spaces.subtree(own).has(parent))
      return `space ${parent} isn't yours or below yours, so you can't make spaces in it from another machine`;
    // The user may have put spaces of this machine's below one on another.
    if (isRemote(caller) && parent !== own && !this.madeBy(own, parent))
      return `space ${parent} wasn't made by you, so you can't make spaces in it`;
    const fields = isRemote(caller) ? FIELDS_FROM_ELSEWHERE : FIELDS;
    const extra = Object.entries(req.settings ?? {}).find(([k, v]) => v !== undefined && !fields.has(k));
    if (extra) return `you can't set ${extra[0]} on a space you make across machines`;
    if (isRemote(caller) && !SHORT_LINE.test(req.name.trim()))
      return "the name has to be one line of at most 80 characters";
    return full ?? this.tooMuch(caller);
  }

  /** Why `caller` can't start the first agent of space `id`, across machines. Counts like notCreate. */
  notStart(caller: AgentSession, id: string): string | undefined {
    const { spaces, agents } = this.deps;
    if (!isRemote(caller) && !spaceIsRemote(spaces, agents, id)) return undefined;
    const what = `space ${id} has no agent yet, and you can't start one on or from another machine`;
    const closed = this.closed(caller, spaces.get(id).settings.host);
    if (closed) return `${what}: ${closed}, so only the user can start it`;
    const own = this.ownSpace(caller);
    if (!own || !spaces.subtree(own).has(id) || !this.madeBy(own, id))
      return `${what}: neither you nor a space you made made it, so only the user can start it`;
    // The user may have changed it since. (message_agent compares it for an agent here, whatever the machine.)
    const mode = spaces.get(id).settings.permissionMode;
    const yours = modeFor(caller, spaces, spaces.get(id).settings.host);
    if (isRemote(caller) && !allowsAsMuch(yours, mode))
      return `${what}: its permission mode (${mode ?? "default"}) isn't yours (${yours}), so only the user can start it`;
    return this.tooMuch(caller);
  }

  /** Why `caller` can't delete space `id` with everything under it, some of it across machines. */
  notDelete(caller: AgentSession | undefined, id: string, files: boolean): string | undefined {
    const { spaces, agents } = this.deps;
    const own = this.ownSpace(caller);
    if (!own || id === own || !spaces.subtree(own).has(id))
      return `space ${id} isn't below yours, so you can't delete it`;
    const others = [...spaces.subtree(id)].filter(
      (s) => (isRemote(caller) || spaceIsRemote(spaces, agents, s)) && !this.madeBy(own, s),
    );
    if (others.length)
      return `space ${others[0]} is on another machine than you or Meatspace, and neither you nor a space you made made it: only the user can delete it`;
    for (const s of spaces.subtree(id)) {
      // Its agent can still be on the machine the space was on before.
      const on = [spaces.get(s).settings.host, agents.ofSpace(s)?.host ?? spaces.get(s).settings.host];
      const closed = on.filter((h) => isRemote(caller) || isRemote({ host: h })).map((h) => this.closed(caller, h));
      const no = closed.find((why) => why);
      if (no) return `you can't delete space ${id}: ${no}, so only the user can`;
    }
    if (files) return "you can't delete files across machines: leave out `files`";
    return undefined;
  }

  /** Whether the space `own`, or one it made (and so on), made space `id`. */
  private madeBy(own: string, id: string): boolean {
    return this.makers(id).includes(own);
  }

  /** The space whose agent made space `id`, the one that made that, and so on. */
  private makers(id: string): string[] {
    const { spaces } = this.deps;
    const by = spaces.has(id) ? spaces.get(id).createdBy : undefined;
    return by ? [by, ...this.makers(by)] : [];
  }

  /** Why `caller` can't make one more on `host`, if it's on another machine, or was made from one, that has its most. */
  private full(caller: AgentSession | undefined, host = LOCAL_HOST): string | undefined {
    const { spaces } = this.deps;
    const own = this.ownSpace(caller);
    if (!own) return undefined;
    const hostOf = (id: string) => (spaces.has(id) && spaces.get(id).settings.host) || LOCAL_HOST;
    const machines = new Set([caller?.host ?? LOCAL_HOST, ...[own, ...this.makers(own)].map(hostOf)]);
    machines.delete(LOCAL_HOST);
    for (const machine of machines) {
      const there = host === machine;
      const made = [...spaces.subtree(HOME_SPACE_ID)].filter(
        (id) => (hostOf(id) === machine) === there && this.makers(id).some((by) => hostOf(by) === machine),
      );
      if (made.length >= (there ? MOST.own : MOST.others))
        return `agents on the machine "${machine}" already have ${made.length} spaces they made ${there ? "there" : "on other machines"}, the most they can at a time: delete one first`;
    }
    return undefined;
  }

  /** Why the user's setting keeps `caller` from making agents on `host` (Meatspace's own without one), across machines. */
  private closed(caller: AgentSession | undefined, host = LOCAL_HOST): string | undefined {
    const from = this.deps.setting();
    if (from === "off") return `${SETTING} is "No"`;
    if (from === "from-anywhere" || !isRemote(caller) || host === caller?.host) return undefined;
    return `${SETTING} lets agents on your machine create them only there`;
  }

  private ownSpace(caller?: AgentSession) {
    const id = caller?.spaceId;
    return id && this.deps.spaces.has(id) ? id : undefined;
  }

  private tooMuch(caller?: AgentSession) {
    if (!isRemote(caller) || this.limit.allow(caller?.host as string)) return undefined;
    return "too many agents made from this machine just now: wait a few minutes";
  }
}
