import { CreateSiteRequest, CreateTaskRequest, SetModelRequest, taskLog, UpdateSpaceRequest } from "@meatspace/shared";
import type { Context } from "hono";
import type { AgentManager } from "../agents/manager";
import { hostOf, RateLimit } from "../agents/off-machine";
import type { FlowStore } from "../flows/store";
import { LEVEL_NAMES, type MachineLevels } from "../machines/levels";
import type { SpaceStore } from "../spaces/store";
import { savedFor, type Tasks } from "../tasks/tasks";

/**
 * What an agent without full access (see MachineLevels) has of the API: what acts only on its own space. Set on the
 * request once it's let through, for the routes that answer or act differently for it.
 */
export type OwnOnly = { spaceId: string; host: string };

declare module "hono" {
  interface ContextVariableMap {
    ownOnly?: OwnOnly;
  }
}

export type OwnSpaceDeps = {
  agents: AgentManager;
  spaces?: SpaceStore | undefined;
  tasks?: Tasks | undefined;
  flows?: FlowStore | undefined;
  levels: MachineLevels;
};

type Call = { c: Context; own: OwnOnly; deps: OwnSpaceDeps; params: Record<string, string> };
type Check = (call: Call) => string | undefined | Promise<string | undefined>;

/** A body the route would refuse anyway has nothing to check here: it parses it with the same schema. */
async function bodyOf<T>(c: Context, schema: { safeParse(x: unknown): { data?: T } }): Promise<T | undefined> {
  return schema.safeParse(await c.req.json().catch(() => undefined)).data;
}

/** A model's or thinking level's name: from an unheard machine, nothing that reads as a message. */
const PLAIN_NAME = /^[\w.:[\]-]{1,64}$/;

/** A model or thinking level picked for the running agent, which its space keeps as its setting. */
const picked: Check = async ({ c, own, deps }) => {
  const value = (await bodyOf(c, SetModelRequest))?.value;
  return !value || PLAIN_NAME.test(value) || deps.levels.heard({ host: own.host })
    ? undefined
    : "that's no model or thinking level";
};

/** The settings an agent may change on its own space. A new one is refused until it's listed here. */
const SETTINGS = new Set(
  "folder host role model effort hearAboutSubspaces description color needsYou tags siteFolder".split(" "),
);

/** Why the change to the space's name and settings isn't the agent's to make. */
const spaceChange: Check = async ({ c, own, deps }) => {
  const body = await bodyOf(c, UpdateSpaceRequest);
  if (!body) return undefined;
  const settings = body.settings ?? {};
  const closed = Object.keys(settings).find((key) => !SETTINGS.has(key));
  if (closed) return `only the user can set ${closed} from your machine`;
  if (settings.host !== undefined && settings.host !== own.host) return "only the user can move a space";
  const role = deps.spaces?.get(own.spaceId).settings.role;
  // A role's instructions are the user's, and every space can share them.
  if (settings.role !== undefined && (settings.role ?? undefined) !== role)
    return "only the user can choose your space's role";
  if (deps.levels.heard({ host: own.host })) return undefined;
  // What other agents read of a space, which would be a way to tell them something.
  const read = [
    body.name !== undefined && "name",
    settings.tags !== undefined && "tags",
    settings.description !== undefined && "description",
    settings.folder?.kind === "existing" && "folder",
    settings.siteFolder !== undefined && settings.siteFolder !== "site" && "site folder",
  ].find((x): x is string => !!x);
  const free = [settings.model, settings.effort].some((x) => x && !PLAIN_NAME.test(x));
  if (free) return "that's no model or thinking level";
  return (
    read &&
    `other agents read a space's ${read}, and the user's setting for your machine is "${LEVEL_NAMES[deps.levels.of(own.host)]}": only the user can change it`
  );
};

/** A new Site's folder name, which other agents read with the space's settings. */
const siteFolder: Check = async ({ c, own, deps }) => {
  const body = await bodyOf(c, CreateSiteRequest);
  return !body || body.folder === "site" || deps.levels.heard({ host: own.host })
    ? undefined
    : 'from your machine a Site goes in the folder "site": other agents read its name';
};

/** Whether the workflow is already one of the space's, so running it gives the machine nothing new. */
const usesWorkflow = ({ own, deps }: Call, id: string) =>
  !!deps.flows?.uses.of(own.spaceId).includes(id) ||
  !!deps.tasks
    ?.list()
    .some((t) => t.spaceId === own.spaceId && t.action.kind === "workflow" && t.action.workflow === id);

const NOT_LISTED = "only a workflow your space already uses can be run or scheduled from your machine";

const listedWorkflow: Check = (call) => (usesWorkflow(call, call.params.workflow as string) ? undefined : NOT_LISTED);

const ELSEWHERE = "it was saved for another machine: you can only delete or replace it";

/** Why the schedule as asked for would reach further than the space. */
const schedule: Check = async (call) => {
  const { c, own, deps, params } = call;
  const body = await bodyOf(c, CreateTaskRequest);
  if (!body) return undefined;
  if (body.spaceId !== own.spaceId) return "your schedules belong to your own space";
  if (body.output && body.output.spaceId !== own.spaceId) return "a schedule's result can only go to your own space";
  const old = params.task ? deps.tasks?.list().find((t) => t.id === params.task) : undefined;
  // Unchanged, a command would go on running where it was saved for.
  if (body.action.kind === "process" && old?.action.kind === "process" && savedFor(old) !== own.host) return ELSEWHERE;
  if (body.action.kind === "workflow" && !usesWorkflow(call, body.action.workflow)) return NOT_LISTED;
  return undefined;
};

/** Why running the schedule now would reach further than the space. */
const runNow: Check = ({ own, deps, params }) => {
  const task = deps.tasks?.list().find((t) => t.id === params.task);
  if (task?.output && task.output.spaceId !== own.spaceId)
    return "its result goes to another space, so only the user can run it now";
  return task?.action.kind === "process" && savedFor(task) !== own.host ? ELSEWHERE : undefined;
};

/**
 * Everything such an agent has, and what's checked beside the path: `:space` is its own space, `:task` one of that
 * space's schedules, `:log` the log of one, `*` the rest of the path. Whatever isn't here is refused, a new route too.
 */
const OWN: [method: string, path: string, check?: Check][] = [
  ["GET", "routes"],
  ["GET", "usage"],
  ["GET", "spaces/:space"],
  ["PATCH", "spaces/:space", spaceChange],
  ["GET", "spaces/:space/usage"],
  ["GET", "spaces/:space/agent"],
  ["GET", "spaces/:space/agent/work"],
  ["GET", "spaces/:space/agent/work/:run"],
  ["POST", "spaces/:space/agent/restart"],
  ["PUT", "spaces/:space/agent/model", picked],
  ["PUT", "spaces/:space/agent/effort", picked],
  ["POST", "spaces/:space/seen"],
  ["GET", "spaces/:space/docs"],
  ["GET", "spaces/:space/docs/*"],
  ["PUT", "spaces/:space/docs/*"],
  ["DELETE", "spaces/:space/docs/*"],
  ["POST", "spaces/:space/move-doc"],
  ["GET", "spaces/:space/doc-tree"],
  ["POST", "spaces/:space/doc-folders"],
  ["GET", "spaces/:space/doc-folders/*"],
  ["DELETE", "spaces/:space/doc-folders/*"],
  ["POST", "spaces/:space/move-doc-folder"],
  ["GET", "spaces/:space/files"],
  ["GET", "spaces/:space/file/*"],
  ["GET", "spaces/:space/text/*"],
  ["PUT", "spaces/:space/text/*"],
  ["GET", "spaces/:space/attachment/*"],
  ["POST", "spaces/:space/site", siteFolder],
  ["POST", "spaces/:space/site/adopt"],
  ["GET", "spaces/:space/workflows"],
  ["DELETE", "spaces/:space/workflows/:workflow"],
  ["POST", "spaces/:space/workflows/:workflow/run", listedWorkflow],
  ["GET", "tasks"],
  ["POST", "tasks", schedule],
  ["GET", "tasks/:task"],
  ["PUT", "tasks/:task", schedule],
  ["DELETE", "tasks/:task"],
  ["POST", "tasks/:task/run", runNow],
  ["POST", "tasks/:task/stop"],
  ["GET", "activity/sessions/:log"],
  ["POST", "notifications/send"],
];

/** The path's params if it fits the pattern. `template`: the path is a route's, with its own `:params` in it. */
function fit(pattern: string, path: string, template = false): Record<string, string> | undefined {
  const want = pattern.split("/");
  const got = path.slice("/api/".length).split("/");
  const rest = want.at(-1) === "*";
  if (rest ? got.length < want.length : got.length !== want.length) return undefined;
  const params: Record<string, string> = {};
  for (const [i, part] of want.entries()) {
    const value = got[i] as string;
    if (part === "*") break;
    // A route's own literal part (`spaces/whats-new`) is no id.
    if (part.startsWith(":") && value && (!template || value.startsWith(":"))) params[part.slice(1)] = value;
    else if (part !== value) return undefined;
  }
  return params;
}

/** Whether such an agent can use the route at all, for listing what it has. */
export const isOwnRoute = ({ method, path }: { method: string; path: string }) =>
  OWN.some(([m, pattern]) => m === method && !!fit(pattern, path, true));

/** Changes, per machine and levels: whoever controls a machine controls all its agents. */
const limits = new WeakMap<MachineLevels, { changes: RateLimit; alerts: RateLimit }>();

function within(levels: MachineLevels, host: string, path: string) {
  const of = limits.get(levels) ?? { changes: new RateLimit(120), alerts: new RateLimit() };
  limits.set(levels, of);
  return (path === "/api/notifications/send" ? of.alerts : of.changes).allow(host);
}

/** Its own space, if it's that space's agent and on the machine the space is set to. */
function ownOf({ agents, spaces }: OwnSpaceDeps, session = "") {
  const caller = agents.get(session);
  const spaceId = caller?.spaceId;
  if (!spaceId || !spaces?.has(spaceId) || agents.ofSpace(spaceId)?.id !== session) return undefined;
  const host = hostOf(caller);
  return hostOf(spaces.get(spaceId).settings) === host ? { spaceId, host } : undefined;
}

/** Why the call of an agent without full access is refused, if it is; let through, `ownOnly` is set on it. */
export async function notOwnSpace(
  c: Context,
  deps: OwnSpaceDeps,
): Promise<{ status: 403 | 429; error: string } | undefined> {
  const session = c.get("agentSession");
  const refused = (why?: string) => ({
    status: 403 as const,
    error: why ?? (deps.levels.notApi(deps.agents.get(session ?? "")) as string),
  });
  const own = ownOf(deps, session);
  if (!own) return refused();
  const read = c.req.method === "GET" || c.req.method === "HEAD";
  const method = c.req.method === "HEAD" ? "GET" : c.req.method;
  for (const [m, pattern, check] of OWN) {
    const params = m === method ? fit(pattern, c.req.path) : undefined;
    if (!params || (params.space && params.space !== own.spaceId)) continue;
    // Only one found to be its own: whatever else the path names is refused.
    if (params.task && !deps.tasks?.list().some((t) => t.id === params.task && t.spaceId === own.spaceId)) break;
    // The only logs it reads: its schedules' runs.
    if (params.log && !deps.tasks?.list().some((t) => taskLog(t.id) === params.log && t.spaceId === own.spaceId)) break;
    const why = await check?.({ c, own, deps, params });
    if (why) return refused(why);
    if (!read && !within(deps.levels, own.host, c.req.path))
      return { status: 429, error: "too much from this machine just now: wait a few minutes" };
    c.set("ownOnly", own);
    return undefined;
  }
  return refused();
}
