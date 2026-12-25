import { CreateSpaceRequest, HOME_SPACE_ID } from "@meatspace/shared";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AgentManager } from "../agents/manager";
import { isRemote, spaceIsRemote } from "../agents/off-machine";
import type { Subscriptions } from "../chain/subscriptions";
import { isElsewhere } from "../machines/terminals";
import type { SpaceStore } from "../spaces/store";
import type { Tasks } from "../tasks/tasks";
import type { TerminalBackend } from "../terminals/backend";

type Deps = {
  agents: AgentManager;
  spaces?: SpaceStore | undefined;
  terminals: TerminalBackend;
  tasks?: Tasks | undefined;
  subscriptions?: Subscriptions | undefined;
};

/** Parts of the API that hold nothing on another machine. `account`, `logout` and `setup` are the user's anyway. */
const NOT_ON_A_HOST = new Set(
  "account activity flows health instructions logout notifications reporting roles routes settings setup system usage".split(
    " ",
  ),
);

/** The parts that reach hosts, each with its rule in staysHere. */
const HOST_AREAS = new Set("spaces agents terminals tasks subscriptions agent-clis hosts".split(" "));

/** What can be read of a space on another machine: what this one holds about it, nothing that reaches the host. */
const READ_HERE = new Set(["", "agent", "agent/work", "agent/events", "agent/briefing", "summary", "usage"]);

/**
 * Keeps agents' API calls on their own machine (the user's cookie isn't limited). Agents on other hosts have no API
 * at all. Agents here are refused whatever acts on another host. It refuses by default: under spaces and sessions
 * anything on a remote one that isn't a listed read.
 */
export const ownMachineOnly = (deps: Deps) =>
  createMiddleware(async (c, next) => {
    const caller = c.get("agentSession");
    if (!caller) return next();
    if (isRemote(deps.agents.get(caller)))
      return c.json({ error: "agents on other machines can't use the app's API" }, 403);
    const [area = ""] = c.req.path.slice("/api/".length).split("/");
    // A part of the API not listed here is closed to agents until it is, and reads as not there.
    if (!HOST_AREAS.has(area) && !NOT_ON_A_HOST.has(area)) return c.json({ error: "not found" }, 404);
    if (!(await staysHere(c, deps)))
      return c.json({ error: "agents can't act on another machine: only message its agents (message_agent)" }, 403);
    await next();
  });

async function staysHere(c: Context, deps: Deps): Promise<boolean> {
  const read = c.req.method === "GET" || c.req.method === "HEAD";
  const [area = "", ...path] = c.req.path.slice("/api/".length).split("/");
  // A body the route would refuse anyway reads as empty.
  const body = async () => ((await c.req.json().catch(() => undefined)) ?? {}) as Record<string, never>;
  const { agents, spaces } = deps;
  const remoteSpace = (id: unknown) => typeof id === "string" && !!spaces?.has(id) && spaceIsRemote(spaces, agents, id);
  const remoteSession = (id: unknown) => typeof id === "string" && isRemote(agents.get(id));
  switch (area) {
    case "spaces": {
      const [id, ...rest] = path;
      if (!id) return read || !createsElsewhere(await body(), spaces);
      // What deleting it takes is found by looking in the folders, on whichever hosts they are.
      if (read && rest.join("/") === "deletion") return !(await reachesElsewhere(id, deps));
      if (read) return READ_HERE.has(rest.join("/")) || !remoteSpace(id);
      if (remoteSpace(id)) return false;
      const action = rest.join("/");
      if (c.req.method === "PATCH" && !action)
        return !isRemote(((await body()) as { settings?: { host?: string } }).settings);
      if (c.req.method === "DELETE" && !action) return !(await reachesElsewhere(id, deps));
      if (action === "move") {
        const to = ((await body()) as { parentId?: unknown }).parentId;
        return !remoteSpace(to) && !(await reachesElsewhere(id, deps));
      }
      return true;
    }
    case "agents": {
      const [kind, id] = path;
      if (kind === "hosts") return !id || id === "local";
      if (read) return true;
      return id ? !remoteSession(id) : !isRemote(await body());
    }
    case "terminals": {
      const [id] = path;
      // Before anything looks it up, which would ask the machine.
      if (id && isElsewhere(id)) return false;
      if (read) return true;
      if (!id) return !remoteSpace(((await body()) as { spaceId?: unknown }).spaceId);
      const terminal = await deps.terminals.get(id);
      return !terminal || !(terminal.remote || remoteSpace(terminal.spaceId));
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

/** Whether creating a space as `body` asks would put it on another machine (its host, or else its parent's). */
function createsElsewhere(body: unknown, spaces?: SpaceStore) {
  const req = CreateSpaceRequest.safeParse(body);
  if (!req.success || !spaces) return false;
  const parent = req.data.parentId ?? HOME_SPACE_ID;
  return spaces.has(parent) && isRemote(spaces.withDefaults(req.data).settings);
}

/** Whether deleting or moving the space touches another machine: a space, agent or terminal there, anywhere under it. */
async function reachesElsewhere(id: string, { spaces, agents, terminals }: Deps) {
  if (!spaces?.has(id)) return false;
  const under = spaces.subtree(id);
  if ([...under].some((s) => spaceIsRemote(spaces, agents, s))) return true;
  // Without herdr-core there are no terminals to end.
  const open = await terminals.list(undefined, { hereOnly: true }).catch(() => []);
  return open.some((t) => t.remote && under.has(t.spaceId));
}
