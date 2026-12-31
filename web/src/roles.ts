import { Role, RoleList, type UpdateRoleRequest } from "@meatspace/shared";
import { api, postJson, putJson } from "./api";
import { type Option, withValue } from "./ui/Field";
import { useList } from "./useList";

/** A role as its edit form holds it: strings for the fields, tools as a list (null: every tool). */
export type RoleDraft = {
  id: string;
  name: string;
  description: string;
  model: string;
  permissionMode: string;
  tools: string[] | null;
  prompt: string;
};
export const emptyRole: RoleDraft = {
  id: "",
  name: "",
  description: "",
  model: "",
  permissionMode: "",
  tools: null,
  prompt: "",
};

export const toDraft = (r: Role): RoleDraft => ({
  id: r.id,
  name: r.name,
  description: r.description,
  model: r.model ?? "",
  permissionMode: r.permissionMode ?? "",
  tools: r.tools ?? null,
  prompt: r.prompt,
});
export const fromDraft = (d: RoleDraft): UpdateRoleRequest => ({
  name: d.name.trim(),
  description: d.description.trim(),
  prompt: d.prompt,
  ...(d.model.trim() ? { model: d.model.trim() } : {}),
  ...(d.permissionMode ? { permissionMode: d.permissionMode } : {}),
  // A limited role always keeps the tools it can't do without.
  ...(d.tools ? { tools: [...new Set([...d.tools.filter(Boolean), ...ALWAYS_TOOLS])] } : {}),
});

/** The models a role usually picks, by alias; "" keeps the agent's default. A role can name any other. */
export const MODELS: Record<string, string> = { "": "Default", opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" };
/** Claude Code's permission modes, as the composer names them; "" leaves it to the server (Auto). */
export const MODES: Record<string, string> = {
  "": "Auto",
  default: "Ask",
  acceptEdits: "Accept edits",
  plan: "Plan",
};

const BYPASS = "bypassPermissions";
export const modeName = (mode: string) => (mode === BYPASS ? "Bypass permissions" : (START_MODES[mode] ?? mode));

/** The permission modes a space's agent can start in; the server's own default is `auto`. */
export const START_MODES = Object.fromEntries(Object.entries(MODES).map(([v, label]) => [v || "auto", label]));

/** The permission modes an agent CLI's sessions can start in (Codex has no Accept edits or Plan). */
export const startModes = (cli: string): Record<string, string> =>
  cli === "codex" ? { auto: "Auto", default: "Ask" } : START_MODES;

/** What a change of agent CLI takes with it: the model is the old one's name, and so may the mode be. */
export const onSwitch = (cli: string, permissionMode: string) => ({
  model: "",
  permissionMode: permissionMode in startModes(cli) ? permissionMode : "default",
});

/** A select's options, with `value` added when it isn't one of them (a model id, say). */
export const optionsWith = (choices: Record<string, string>, value: string): Option[] =>
  withValue(
    Object.entries(choices).map(([v, label]) => ({ value: v, label })),
    value,
    // The one mode a session can be put in that isn't one to start in.
    value === BYPASS ? { label: modeName(BYPASS) } : undefined,
  );

type ToolGroup = {
  label: string;
  tools: string[];
  /** Any one of these alone ticks the group: the rest only go with it, or it's another name for it. */
  enough?: string[];
};
/** Claude Code's tools in groups a person can pick from. */
export const TOOL_GROUPS: ToolGroup[] = [
  { label: "Read and search", tools: ["Read", "Grep", "Glob"] },
  { label: "Edit files", tools: ["Edit", "Write", "NotebookEdit"] },
  { label: "Run commands", tools: ["Bash", "BashOutput", "KillShell"], enough: ["Bash"] },
  { label: "Web fetch", tools: ["WebFetch", "WebSearch"] },
  // Claude Code renamed Task to Agent and takes either.
  { label: "Start sub-agents", tools: ["Task", "Agent"], enough: ["Task", "Agent"] },
  {
    label: "Message other agents",
    tools: ["whoami", "list_roles", "start_worker", "message_agent", "report", "inspect_space", "branch_summary"].map(
      (t) => `mcp__meatspace__${t}`,
    ),
  },
];
const list = new Intl.ListFormat("en");
/** A group as a role with `tools` has it: what it has of it, and in words when that's only a part. */
export function groupState({ tools: group, enough }: ToolGroup, tools: string[]) {
  const picked = group.filter((t) => tools.includes(t));
  const whole = picked.length === group.length || !!enough?.some((t) => picked.includes(t));
  const names = picked.map((t) => t.replace("mcp__meatspace__", ""));
  return { picked, whole, partly: !whole && picked.length ? `Only ${list.format(names)}` : undefined };
}

/**
 * Tools a limited role keeps whatever groups are picked: without them an agent can't leave plan
 * mode, keep its to-do list or use skills.
 */
export const ALWAYS_TOOLS = ["ExitPlanMode", "TodoWrite", "Skill"];

/** A role's model and mode in words, for its row: "Opus · Plan". */
export const roleLine = (r: Role) =>
  [
    MODELS[r.model ?? ""] ?? r.model,
    MODES[r.permissionMode === "auto" ? "" : (r.permissionMode ?? "")] ?? r.permissionMode,
  ].join(" · ");

/** A new role's id from its name: lowercase words joined by dashes. */
export const idFrom = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const roleUrl = (id: string) => `/api/roles/${encodeURIComponent(id)}`;

const parseRoles = (body: unknown) => RoleList.parse(body);
/** Every role in the Claude agents folder (files that don't parse with their error), with `refresh`. */
export const useRoles = () => useList("/api/roles", parseRoles);

export const getRole = async (id: string) => Role.parse(await (await api(roleUrl(id))).json());

export const createRole = async (draft: RoleDraft) =>
  Role.parse(await (await postJson("/api/roles", { id: draft.id, ...fromDraft(draft) })).json());

/** Saves the role over the version it was loaded at; a change on disk since is a 412. */
export const updateRole = async (draft: RoleDraft, version: string) =>
  Role.parse(await (await putJson(roleUrl(draft.id), fromDraft(draft), { "if-match": version })).json());

export const deleteRole = (id: string, version: string) =>
  api(roleUrl(id), { method: "DELETE", headers: { "if-match": version } });

/** Makes the role the default for new spaces, or with `on` false stops it being the default. */
export const setDefaultRole = (id: string, on: boolean) =>
  api(`${roleUrl(id)}/default`, { method: on ? "PUT" : "DELETE" });
