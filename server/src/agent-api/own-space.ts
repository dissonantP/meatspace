import {
  AGENT_CLIS,
  CreateSiteRequest,
  CreateSpaceRequest,
  CreateTaskRequest,
  DEFAULT_AGENT_CLI,
  HOME_SPACE_ID,
  MoveSpaceRequest,
  SetModelRequest,
  taskLog,
  UpdateSpaceRequest,
} from "@meatspace/shared";
import type { Context } from "hono";
import type { AgentManager } from "../agents/manager";
import { allowsAsMuch, callerMode, DEFAULT_MODE } from "../agents/modes";
import { hostOf, RateLimit } from "../agents/off-machine";
import type { FlowStore } from "../flows/store";
import { LEVEL_NAMES, type MachineLevels } from "../machines/levels";
import type { RoleStore } from "../roles/store";
import { isIn } from "../spaces/move-source";
import type { SpaceStore } from "../spaces/store";
import { savedFor, type Tasks } from "../tasks/tasks";
import type { TerminalBackend } from "../terminals/backend";

/**
 * What an agent without full access (see MachineLevels) has of the API: what acts only on its own space and the ones
 * below it on its own machine. Set on the request once it's let through, for the routes that answer or act differently
 * for it.
 */
export type OwnOnly = {
  spaceId: string;
  host: string;
  /** Whether it administers the space: its own, or one below it that is, and whose agent is, on its machine. */
  has(id: string): boolean;
};

declare module "hono" {
  interface ContextVariableMap {
    ownOnly?: OwnOnly;
  }
}

export type OwnSpaceDeps = {
  agents: AgentManager;
  spaces?: SpaceStore | undefined;
  tasks?: Tasks | undefined;
  terminals: TerminalBackend;
  flows?: FlowStore | undefined;
  levels: MachineLevels;
  roles?: RoleStore | undefined;
};

/** `space`: the one the path names, or else the caller's own. */
type Call = { c: Context; own: OwnOnly; deps: OwnSpaceDeps; params: Record<string, string>; space: string };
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
  return !value || PLAIN_NAME.test(value) || deps.levels.heard(own) ? undefined : "that's no model or thinking level";
};

/** The settings an agent may change on its own space. A new one is refused until it's listed here. */
const SETTINGS = new Set(
  "folder host role agentCli model effort hearAboutSubspaces description color needsYou tags siteFolder".split(" "),
);

const heard = ({ own, deps }: Call) => deps.levels.heard(own);

const roleOf = ({ deps }: Call, id: string | undefined) => {
  const found = deps.roles?.list().find((r) => r.id === id);
  return found && !("error" in found) ? found : undefined;
};

/**
 * Why the space's next agent, on that role, could do more unasked than the one it has: a role's tool list limits it,
 * and without a permission mode of the space's own, which is the user's, it starts in the role's.
 */
function looser(call: Call, role: string | undefined) {
  const { deps, space } = call;
  const { permissionMode, role: old } = deps.spaces?.get(space).settings ?? {};
  const only = roleOf(call, old)?.tools;
  if (only && !roleOf(call, role)?.tools?.every((t) => only.includes(t)))
    return "its role limits its tools: only the user can lift that";
  if (permissionMode !== undefined) return undefined;
  const was = deps.agents.ofSpace(space)?.modes?.currentModeId ?? roleOf(call, old)?.permissionMode ?? DEFAULT_MODE;
  return allowsAsMuch(was, roleOf(call, role)?.permissionMode ?? DEFAULT_MODE)
    ? undefined
    : "its next agent would run in a looser permission mode: only the user can do this";
}

/** Why the role or agent CLI asked for isn't the agent's to pick. */
function picks(call: Call, asked: { role?: string | null | undefined; agentCli?: string | undefined }) {
  const now = call.deps.spaces?.get(call.space).settings;
  const role = asked.role === undefined ? now?.role : (asked.role ?? undefined);
  const agentCli = asked.agentCli ?? now?.agentCli ?? DEFAULT_AGENT_CLI;
  const switches = agentCli !== (now?.agentCli ?? DEFAULT_AGENT_CLI);
  if (role === now?.role && !switches) return undefined;
  // A role's instructions reach the machine of whoever runs on it, and another CLI spends another account.
  if (!heard(call)) return "only the user can choose a space's role or agent CLI from your machine";
  if (!Object.hasOwn(AGENT_CLIS, agentCli)) return "there's no such agent CLI";
  if (role && !roleOf(call, role)) return "there's no such role";
  // Another CLI has no plan mode, and starts it asking instead.
  if (switches && now?.permissionMode === "plan")
    return "only the user can change the agent CLI of a space in Plan mode";
  return looser(call, role);
}

const newConversation: Check = (call) => looser(call, call.deps.spaces?.get(call.space).settings.role);

/** Why the change to the space's name and settings isn't the agent's to make. */
const spaceChange: Check = async (call) => {
  const { c, own, deps } = call;
  const body = await bodyOf(c, UpdateSpaceRequest);
  if (!body) return undefined;
  const settings = body.settings ?? {};
  const closed = Object.keys(settings).find((key) => !SETTINGS.has(key));
  if (closed) return `only the user can set ${closed} from your machine`;
  if (settings.host !== undefined && settings.host !== own.host) return "only the user can move a space";
  const no = picks(call, settings);
  if (no) return no;
  if (heard(call)) return undefined;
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
    `other agents read a space's ${read}, and the user's setting for ${deps.levels.whose(own)} is "${LEVEL_NAMES[deps.levels.of(own)]}": only the user can change it`
  );
};

/** A new Site's folder name, which other agents read with the space's settings. */
const siteFolder: Check = async ({ c, own, deps }) => {
  const body = await bodyOf(c, CreateSiteRequest);
  return !body || body.folder === "site" || deps.levels.heard(own)
    ? undefined
    : 'from your machine a Site goes in the folder "site": other agents read its name';
};

/** Whether the workflow is already one of the space's, so running it gives the machine nothing new. */
const usesWorkflow = ({ deps }: Call, space: string, id: string) =>
  !!deps.flows?.uses.of(space).includes(id) ||
  !!deps.tasks?.list().some((t) => t.spaceId === space && t.action.kind === "workflow" && t.action.workflow === id);

const NOT_LISTED = "only a workflow the space already uses can be run or scheduled from your machine";

/** Words for another space's agent are a message to it, which only a machine whose agents are heard may start. */
const NOT_HEARD = "from your machine you can't send another space's agent anything: only your own schedules are yours";

const runWorkflow: Check = (call) => {
  if (call.space !== call.own.spaceId && !heard(call)) return NOT_HEARD;
  return usesWorkflow(call, call.space, call.params.workflow as string) ? undefined : NOT_LISTED;
};

const ELSEWHERE = "it was saved for another machine: you can only delete or replace it";

/** Whether a schedule of the agent's may wake that space: one with no agent starts it in its mode, not a looser one. */
function mayWake({ c, own, deps }: Call, space: string) {
  if (space === own.spaceId || deps.agents.ofSpace(space)) return true;
  const caller = deps.agents.get(c.get("agentSession") ?? "");
  return deps.spaces?.get(space).settings.permissionMode === callerMode(caller, deps.spaces);
}

/** Why the schedule's words or result would go where the agent may not send or start them. */
function reachOf(call: Call, spaces: string[], woken: string[]) {
  if (spaces.some((s) => !call.own.has(s)))
    return "schedules belong to your own space and those below it on your machine";
  if (spaces.some((s) => s !== call.own.spaceId) && !heard(call)) return NOT_HEARD;
  return woken.every((s) => mayWake(call, s))
    ? undefined
    : "that space has no agent, and its permission mode isn't yours, so only the user can start it";
}

/** Why the schedule as asked for would reach too far. */
const schedule: Check = async (call) => {
  const { c, own, deps, params } = call;
  const body = await bodyOf(c, CreateTaskRequest);
  if (!body) return undefined;
  const old = params.task ? deps.tasks?.list().find((t) => t.id === params.task) : undefined;
  const to = body.output?.spaceId;
  const no = reachOf(
    call,
    [body.spaceId, ...(to ? [to] : []), ...(old ? [old.spaceId] : [])],
    [...(body.action.kind === "process" ? [] : [body.spaceId]), ...(to ? [to] : [])],
  );
  if (no) return no;
  // Unchanged, a command would go on running where it was saved for.
  if (body.action.kind === "process" && old?.action.kind === "process" && savedFor(old) !== own.host) return ELSEWHERE;
  if (body.action.kind === "workflow" && !usesWorkflow(call, body.spaceId, body.action.workflow)) return NOT_LISTED;
  return undefined;
};

/** Why running the schedule now would reach too far. */
const runNow: Check = (call) => {
  const task = call.deps.tasks?.list().find((t) => t.id === call.params.task);
  if (!task) return undefined;
  const to = task.output?.spaceId;
  if (to && !call.own.has(to))
    return "its result goes to a space you don't administer, so only the user can run it now";
  if (task.action.kind === "process" && savedFor(task) !== call.own.host) return ELSEWHERE;
  const woken = [...(task.action.kind === "process" ? [] : [task.spaceId]), ...(to ? [to] : [])];
  return reachOf(call, [task.spaceId, ...(to ? [to] : [])], woken);
};

/** The settings it may give a space it makes: no preamble, which would later go out as part of the user's message. */
const NEW_SETTINGS = new Set("folder host agentCli model effort hearAboutSubspaces description color tags".split(" "));

const newSpace: Check = async (call) => {
  const { c, own, deps } = call;
  // A name is read by others.
  if (!heard(call))
    return `other agents read a space's name, and the user's setting for ${deps.levels.whose(own)} is "${LEVEL_NAMES[deps.levels.of(own)]}": only the user can make one`;
  // A new one has its machine's level.
  if (deps.levels.belowMachine(own)) return "a new space could do more than yours may: only the user can make one";
  const body = await bodyOf(c, CreateSpaceRequest);
  if (!body) return undefined;
  if (!own.has(body.parentId ?? HOME_SPACE_ID)) return "you can only make spaces under your own or one you administer";
  const settings = body.settings ?? {};
  const closed = Object.entries(settings).find(([key, value]) => value !== undefined && !NEW_SETTINGS.has(key));
  if (closed) return `only the user can set ${closed[0]} from your machine`;
  if (settings.host !== undefined && settings.host !== own.host) return "you can only make spaces on your own machine";
  const cli = deps.agents.get(c.get("agentSession") ?? "")?.cli ?? DEFAULT_AGENT_CLI;
  return settings.agentCli && settings.agentCli !== cli ? "its agent runs on the same agent CLI as you" : undefined;
};

/** Why the space can't go with all that's under it, or be moved with it: all of it has to be the agent's. */
const wholeSubtree: Check = ({ own, deps, space }) =>
  [...(deps.spaces?.subtree(space) ?? [])].every((s) => own.has(s))
    ? undefined
    : "a space under it is on another machine, or may do more than yours: only the user can do this";

const move: Check = async (call) => {
  const to = (await bodyOf(call.c, MoveSpaceRequest))?.parentId;
  if (to !== undefined && !call.own.has(to)) return "you can only move it under your own space or one you administer";
  return wholeSubtree(call);
};

const remove: Check = async (call) => {
  const { c, own, deps, space } = call;
  const no = await wholeSubtree(call);
  if (no) return no;
  const under = deps.spaces?.subtree(space) ?? new Set<string>();
  // All machines' terminals are asked: deleting ends them, and they're the user's.
  const open = await deps.terminals.list().catch(() => []);
  if (open.some((t) => under.has(t.spaceId))) return "a terminal is open in there: only the user can delete it";
  if (c.req.query("files") === undefined) return undefined;
  const folders = (deps.spaces?.list() ?? []).flatMap(({ id, settings: { folder, host } }) =>
    folder?.path && hostOf({ host }) === own.host ? [{ id, ...folder, path: folder.path }] : [],
  );
  const made = folders.filter((f) => under.has(f.id) && f.kind !== "existing");
  return folders.some((f) => !under.has(f.id) && made.some((m) => isIn(f.path, m.path)))
    ? "a space outside it uses one of its folders: leave out `files`"
    : undefined;
};

/**
 * Everything such an agent has, and what's checked beside the path. `:space` is its own space, `:any` that or one below
 * it on its machine, `:below` only one below; `:task` is a schedule of an `:any`, `:log` the log of one, `*` the rest
 * of the path. Whatever isn't here is refused, a new route too.
 */
const OWN: [method: string, path: string, check?: Check][] = [
  ["GET", "routes"],
  ["GET", "usage"],
  ["POST", "spaces", newSpace],
  ["GET", "spaces/:any"],
  ["PATCH", "spaces/:any", spaceChange],
  ["DELETE", "spaces/:below", remove],
  ["POST", "spaces/:below/move", move],
  ["GET", "spaces/:any/deletion", wholeSubtree],
  ["GET", "spaces/:any/usage"],
  ["GET", "spaces/:any/agent"],
  ["GET", "spaces/:any/agent/work"],
  ["GET", "spaces/:any/agent/work/:run"],
  ["POST", "spaces/:any/agent/restart"],
  ["POST", "spaces/:any/agent/cancel"],
  ["POST", "spaces/:any/agent/new-conversation", newConversation],
  ["GET", "spaces/:any/agent/queue"],
  ["POST", "spaces/:any/agent/queue/:entry/send-now"],
  ["POST", "spaces/:any/agent/queue/:entry/move"],
  ["DELETE", "spaces/:any/agent/queue/:entry"],
  // Names and descriptions, to pick one by.
  ["GET", "roles", (call) => (heard(call) ? undefined : "only the user can choose a space's role from your machine")],
  ["PUT", "spaces/:any/agent/model", picked],
  ["PUT", "spaces/:any/agent/effort", picked],
  // Only its own: it says the user has seen what's new there.
  ["POST", "spaces/:space/seen"],
  ["GET", "spaces/:any/docs"],
  ["GET", "spaces/:any/docs/*"],
  ["PUT", "spaces/:any/docs/*"],
  ["DELETE", "spaces/:any/docs/*"],
  ["POST", "spaces/:any/move-doc"],
  ["GET", "spaces/:any/doc-tree"],
  ["POST", "spaces/:any/doc-folders"],
  ["GET", "spaces/:any/doc-folders/*"],
  ["DELETE", "spaces/:any/doc-folders/*"],
  ["POST", "spaces/:any/move-doc-folder"],
  ["GET", "spaces/:any/files"],
  ["GET", "spaces/:any/file/*"],
  ["GET", "spaces/:any/text/*"],
  ["PUT", "spaces/:any/text/*"],
  ["GET", "spaces/:any/attachment/*"],
  ["POST", "spaces/:any/site", siteFolder],
  ["POST", "spaces/:any/site/adopt"],
  ["GET", "spaces/:any/workflows"],
  ["DELETE", "spaces/:any/workflows/:workflow"],
  ["POST", "spaces/:any/workflows/:workflow/run", runWorkflow],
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

export function withinLimit(levels: MachineLevels, host: string, path = "") {
  const of = limits.get(levels) ?? { changes: new RateLimit(120), alerts: new RateLimit() };
  limits.set(levels, of);
  return (path === "/api/notifications/send" ? of.alerts : of.changes).allow(host);
}

/** What it administers, if it's its space's agent and on the machine the space is set to. */
export function ownSpaceOf(
  { agents, spaces, levels }: Pick<OwnSpaceDeps, "agents" | "spaces" | "levels">,
  session = "",
): OwnOnly | undefined {
  const caller = agents.get(session);
  const spaceId = caller?.spaceId;
  if (!spaceId || !spaces?.has(spaceId) || agents.ofSpace(spaceId)?.id !== session) return undefined;
  const host = hostOf(caller);
  // Its agent can still be on the machine the space was on before.
  const onHost = (id: string) => {
    const agent = agents.ofSpace(id);
    return hostOf(spaces.get(id).settings) === host && (!agent || hostOf(agent) === host);
  };
  if (!onHost(spaceId)) return undefined;
  // One below it that may do more than it isn't its to administer: that would be a way to do more.
  const within = (id: string) => levels.within({ host, spaceId: id }, { host, spaceId });
  return { spaceId, host, has: (id) => spaces.has(id) && spaces.subtree(spaceId).has(id) && onHost(id) && within(id) };
}

/** Whether the path's params name only what the pattern lets it: see OWN. */
function names(params: Record<string, string>, own: OwnOnly, tasks: Tasks | undefined) {
  const { space, any, below, task, log } = params;
  if (space && space !== own.spaceId) return false;
  if (any && !own.has(any)) return false;
  if (below && (below === own.spaceId || !own.has(below))) return false;
  const mine = () => tasks?.list().filter((t) => own.has(t.spaceId)) ?? [];
  if (task && !mine().some((t) => t.id === task)) return false;
  // The only logs it reads: its schedules' runs.
  return !log || mine().some((t) => taskLog(t.id) === log);
}

/** What's read of a space below that's only Meatspace's record of it, not its agent's words. */
const RECORD = new Set(["spaces/:any", "spaces/:any/deletion", "spaces/:any/usage"]);

/** Why the read would give an agent that is heard the words of one below it that isn't (see MachineLevels). */
function kept({ own, deps, space }: Call, pattern: string, log: string | undefined) {
  const of = log ? deps.tasks?.list().find((t) => taskLog(t.id) === log)?.spaceId : space;
  if (!of || of === own.spaceId || RECORD.has(pattern)) return undefined;
  const below = { host: own.host, spaceId: of };
  return deps.levels.heard(own) && !deps.levels.heard(below)
    ? `the user's setting for that space is "${LEVEL_NAMES[deps.levels.of(below)]}", so what's said there isn't given to other agents`
    : undefined;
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
  const own = ownSpaceOf(deps, session);
  if (!own) return refused();
  const read = c.req.method === "GET" || c.req.method === "HEAD";
  const method = c.req.method === "HEAD" ? "GET" : c.req.method;
  for (const [m, pattern, check] of OWN) {
    const params = m === method ? fit(pattern, c.req.path) : undefined;
    if (!params || !names(params, own, deps.tasks)) continue;
    const space = params.any ?? params.below ?? own.spaceId;
    const call = { c, own, deps, params, space };
    const why = (read ? kept(call, pattern, params.log) : undefined) ?? (await check?.(call));
    if (why) return refused(why);
    if (!read && !withinLimit(deps.levels, own.host, c.req.path))
      return { status: 429, error: "too much from this machine just now: wait a few minutes" };
    c.set("ownOnly", own);
    return undefined;
  }
  return refused();
}
