import { type AgentSession, CreateSpaceRequest, type Terminal } from "@meatspace/shared";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AgentManager } from "../agents/manager";
import { agentName, hostOf, isMeatspaceHost } from "../agents/off-machine";
import type { Subscriptions } from "../chain/subscriptions";
import type { FlowStore } from "../flows/store";
import { LEVEL_NAMES, type MachineLevels } from "../machines/levels";
import { heldBy } from "../machines/terminals";
import type { RoleStore } from "../roles/store";
import type { AcrossMachines } from "../spaces/across-machines";
import type { SpaceStore } from "../spaces/store";
import type { Tasks } from "../tasks/tasks";
import type { TerminalBackend } from "../terminals/backend";
import { notOwnSpace } from "./own-space";

type Deps = {
  agents: AgentManager;
  spaces?: SpaceStore | undefined;
  terminals: TerminalBackend;
  tasks?: Tasks | undefined;
  subscriptions?: Subscriptions | undefined;
  levels: MachineLevels;
  flows?: FlowStore | undefined;
  roles?: RoleStore | undefined;
  /** Decides who makes and deletes spaces; there whenever `spaces` is. */
  across?: AcrossMachines | undefined;
};

const ONLY_MESSAGES = "agents can't act on another machine: only message its agents (message_agent)";

/**
 * Parts of the API that hold nothing on another machine. `account`, `logout` and `setup` are the user's anyway, as
 * are `instructions`, though the client on a machine that shares them takes a copy of this machine's.
 */
const NOT_ON_A_HOST = new Set(
  "account activity environments flows health instructions linked logout notifications reporting requests roles routes settings setup system usage".split(
    " ",
  ),
);

/** The parts that reach hosts, each with its rule in staysHere. */
const HOST_AREAS = new Set("spaces agents terminals tasks subscriptions agent-clis hosts".split(" "));

/** What can be read of a space on another machine: what this one holds about it, nothing that reaches the host. */
const READ_HERE = new Set(["", "agent", "agent/events", "agent/briefing", "summary", "usage"]);

/**
 * Keeps agents' API calls on their own machine (the user's cookie isn't limited), but for making and deleting spaces
 * as AcrossMachines allows. Agents on other hosts have only what acts on their own space (own-space.ts) unless theirs
 * has full access (see MachineLevels); then they have Meatspace's machine and their own. Agents here are refused whatever acts on another
 * host. It refuses by default: under spaces and sessions anything on a remote one that isn't a listed read.
 */
export const ownMachineOnly = (deps: Deps) =>
  createMiddleware(async (c, next) => {
    const caller = c.get("agentSession");
    if (!caller) return next();
    const session = deps.agents.get(caller);
    if (deps.levels.notApi(session)) {
      const no = await notOwnSpace(c, deps);
      return no ? c.json({ error: no.error }, no.status) : next();
    }
    if (makesOrDeletes(c, deps)) {
      const no = await refusal(c, deps, session);
      return no ? c.json({ error: no }, 403) : next();
    }
    const [area = ""] = c.req.path.slice("/api/".length).split("/");
    // A part of the API not listed here is closed to agents until it is, and reads as not there.
    if (!HOST_AREAS.has(area) && !NOT_ON_A_HOST.has(area)) return c.json({ error: "not found" }, 404);
    if (!(await staysHere(c, deps, session))) return c.json({ error: ONLY_MESSAGES }, 403);
    const unheard = notHeard(c, deps);
    if (unheard) return c.json({ error: unheard }, 403);
    await next();
  });

/** Whether the call makes or deletes a space, which AcrossMachines decides on. */
function makesOrDeletes(c: Context, { spaces }: Deps) {
  const [area, id, ...rest] = c.req.path.slice("/api/".length).split("/");
  return !!spaces && area === "spaces" && !rest.length && c.req.method === (id ? "DELETE" : "POST");
}

/** Why `caller` can't make or delete the space, if it can't. */
async function refusal(c: Context, deps: Deps, caller?: AgentSession): Promise<string | undefined> {
  const { across, spaces, terminals } = deps;
  if (!across || !spaces) return ONLY_MESSAGES;
  if (c.req.method === "POST") {
    const req = CreateSpaceRequest.safeParse(await c.req.json().catch(() => undefined));
    // The route refuses what isn't one.
    return req.success ? across.notCreate(caller, req.data) : undefined;
  }
  const id = c.req.path.slice("/api/spaces/".length);
  if (!spaces.has(id) || !(await reachesElsewhere(id, deps, caller))) return undefined;
  const no = across.notDelete(caller, id, c.req.query("files") !== undefined);
  if (no) return no;
  // A terminal is the user's, and so is what runs in it. Deleting ends those on every machine, so all are asked.
  const under = spaces.subtree(id);
  const open = await terminals.list().catch(() => []);
  return open.some((t) => under.has(t.spaceId))
    ? "a terminal is open in there: only the user can delete it"
    : undefined;
}

/** Whether the call acts only where `caller` may: on Meatspace's own machine and the caller's. */
async function staysHere(c: Context, deps: Deps, caller?: AgentSession): Promise<boolean> {
  const read = c.req.method === "GET" || c.req.method === "HEAD";
  const [area = "", ...path] = c.req.path.slice("/api/".length).split("/");
  // A body the route would refuse anyway reads as empty.
  const body = async () => ((await c.req.json().catch(() => undefined)) ?? {}) as Record<string, never>;
  const { agents, spaces, levels } = deps;
  // A record that names no host is on `local`; a request that names none asks for no other machine.
  const isOff = (x?: { host?: string | undefined }) => !!x && !levels.mayActOn(caller, hostOf(x));
  const namesOff = (x?: { host?: string | undefined }) => !!x?.host && isOff(x);
  const remoteSpace = (id: unknown) =>
    typeof id === "string" && !!spaces?.has(id) && !levels.mayActOnSpace(caller, spaces, agents, id);
  const remoteSession = (id: unknown) => typeof id === "string" && isOff(agents.get(id));
  switch (area) {
    case "spaces": {
      const [id, ...rest] = path;
      // Making and deleting one are decided before this.
      if (!id) return read;
      // Moving one to another machine is the user's, whatever they let agents make there.
      if (rest[0] === "machine-move") return false;
      // What deleting it takes is found by looking in the folders, on whichever hosts they are.
      if (read && rest.join("/") === "deletion") return !(await reachesElsewhere(id, deps, caller));
      if (read) return READ_HERE.has(rest.join("/")) || !remoteSpace(id);
      if (remoteSpace(id)) return false;
      const action = rest.join("/");
      if (c.req.method === "PATCH" && !action)
        return !namesOff(((await body()) as { settings?: { host?: string } }).settings);
      if (action === "move") {
        const to = ((await body()) as { parentId?: unknown }).parentId;
        return !remoteSpace(to) && !(await reachesElsewhere(id, deps, caller));
      }
      return true;
    }
    case "agents": {
      const [kind, id] = path;
      if (kind === "hosts") return !id || !namesOff({ host: id });
      if (read) return true;
      return id ? !remoteSession(id) : !namesOff(await body());
    }
    case "terminals": {
      const [id] = path;
      // Before anything looks it up, which would ask the machine.
      if (id && namesOff({ host: heldBy(id) })) return false;
      if (read) return true;
      if (!id) return !remoteSpace(((await body()) as { spaceId?: unknown }).spaceId);
      const terminal = await deps.terminals.get(id);
      return !terminal || (mayActOnTerminal(deps, caller, terminal) && !remoteSpace(terminal.spaceId));
    }
    case "tasks": {
      if (read) return true;
      type Targets = { spaceId?: unknown; output?: { spaceId?: unknown } | undefined };
      const [id] = path;
      const targets: (Targets | undefined)[] = [
        id ? deps.tasks?.list().find((t) => t.id === id) : undefined,
        c.req.method === "PUT" || !id ? ((await body()) as Targets) : undefined,
      ];
      return !targets.some((t) => remoteSpace(t?.spaceId) || remoteSpace(t?.output?.spaceId));
    }
    case "subscriptions": {
      if (read) return true;
      const [id] = path;
      const watcher = id
        ? deps.subscriptions?.list().find((s) => s.id === id)?.watcher
        : ((await body()) as { watcher?: unknown }).watcher;
      return !remoteSession(watcher);
    }
    case "agent-clis":
      return read || !remoteSpace(((await body()) as { spaceId?: unknown }).spaceId);
    case "hosts":
      return read;
    default:
      return NOT_ON_A_HOST.has(area);
  }
}

/**
 * Why agents aren't given what the call reads: it's what an agent said on a machine whose agents aren't heard (see
 * MachineLevels). Reads of more than one agent (the space tree, a space's summary, the activity log, the tracker) see to it themselves.
 */
function notHeard(c: Context, { agents, spaces, levels }: Deps): string | undefined {
  const [area, id = "", ...rest] = c.req.path.slice("/api/".length).split("/");
  const why = (s?: AgentSession) =>
    s && !levels.heard(s)
      ? `${agentName(s)} said this, and the user's setting for ${levels.isOwn(s) ? "that space" : "that machine"} is "${LEVEL_NAMES[levels.of(s)]}", so other agents aren't given it`
      : undefined;
  if (area === "agents") return rest[0] && rest[1] ? why(agents.get(rest[0])) : undefined;
  if (area !== "spaces" || !spaces?.has(id)) return undefined;
  // The agent itself is read with its title withheld (see spaceAgentRoutes).
  if (rest[0] === "agent" && rest[1]) return why(agents.ofSpace(id));
  return undefined;
}

/** Whether deleting or moving the space touches another machine than Meatspace's and `caller`'s: a space, agent or terminal there, anywhere under it. */
async function reachesElsewhere(id: string, deps: Deps, caller?: AgentSession) {
  const { spaces, agents, terminals, levels } = deps;
  if (!spaces?.has(id)) return false;
  const under = spaces.subtree(id);
  if ([...under].some((s) => !levels.mayActOnSpace(caller, spaces, agents, s))) return true;
  // Without herdr-core there are no terminals to end.
  const open = await terminals.list(undefined, { others: levels.ownOther(caller) }).catch(() => []);
  return open.some((t) => under.has(t.spaceId) && !mayActOnTerminal(deps, caller, t));
}

/** Whether `caller` may act on the machine the terminal is on. */
function mayActOnTerminal({ spaces, levels }: Deps, caller: AgentSession | undefined, t: Terminal): boolean {
  if (!t.remote) return true;
  // One held here for another machine doesn't say which: its space's, unless that has moved here since.
  const host = heldBy(t.id) ?? (spaces?.has(t.spaceId) ? hostOf(spaces.get(t.spaceId).settings) : undefined);
  return !!host && !isMeatspaceHost(host) && levels.mayActOn(caller, host);
}
