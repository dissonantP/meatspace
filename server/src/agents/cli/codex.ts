import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import { ASYNC_TASKS_CAPABILITY_META, type TurnChange, turnChange } from "../async-tasks";
import { type AgentCommand, adapterCommand, type SessionRole } from "../runtime";
import { type AgentCli, isContext } from "./cli";
import { ASK_PROFILE, codexHome } from "./codex-home";
import type { CodexMachine } from "./codex-machine";

/**
 * Variables that could have Codex use something other than the ChatGPT login, or run elsewhere. Every
 * `OPENAI_` and `CODEX_` one goes: the ones Meatspace wants are set below.
 */
const NOT_THE_LOGIN = /^(OPENAI_|CODEX_|DEFAULT_AUTH_REQUEST$|MODEL_PROVIDER$)/;

/** Laid over the config files for every session, a project's `.codex/config.toml` included. */
const CONFIG = {
  // A project's CLAUDE.md, where it has no AGENTS.md.
  project_doc_fallback_filenames: ["CLAUDE.md"],
  project_doc_max_bytes: 200_000,
  // Who is asked, and by whom, whatever a folder's config says (the modes that differ send their own).
  approval_policy: "on-request",
  approvals_reviewer: "user",
  // What a turn that sends none runs under (/review), over a folder's own.
  default_permissions: ASK_PROFILE,
  // The adapter turns one on for the tools it serves, and the warning would show in the chat.
  suppress_unstable_features_warning: true,
  // Its question tool, which outside Plan mode it only has with this (unstable in Codex 0.180).
  features: { default_mode_request_user_input: true },
  // Workspace access is the working folder and no network, whatever config.toml adds to it.
  sandbox_workspace_write: { network_access: false, writable_roots: [] },
  // Codex would give up on a call of our tools after 5 minutes. It has no "none": a day, as our server has its own limit
  // (../../agent-api/time-limit.ts). The adapter adds the rest of the server's entry for a session that has our tools, as
  // every one of Meatspace's does; one started without them would fail ("invalid transport").
  mcp_servers: { meatspace: { tool_timeout_sec: 24 * 60 * 60 } },
};

export function codexEnv(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const rest = Object.fromEntries(Object.entries(env).filter(([name]) => !NOT_THE_LOGIN.test(name)));
  return {
    ...rest,
    CODEX_HOME: home,
    MEATSPACE: "1",
    MEATSTICK: "1",
    NO_BROWSER: "1",
    // Its next-message suggestions are model calls of their own, on the plan, and Meatspace shows none.
    CODEX_ACP_PROMPT_SUGGESTIONS: "false",
    // Every session starts and loads in the strictest mode, sent with its turns, until Meatspace picks its own:
    // without this Codex keeps whatever its config resolves to.
    INITIAL_AGENT_MODE: `permission-profile:${ASK_PROFILE}`,
    CODEX_CONFIG: JSON.stringify(CONFIG),
  };
}

/** The pinned codex-acp adapter, run with this Node. It brings its own Codex and uses the local ChatGPT login. */
export function codexAdapterCommand(folders: Parameters<typeof codexHome>[0]): AgentCommand {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve("@agentclientprotocol/codex-acp/package.json");
  const pkg: { bin: Record<string, string> } = require(pkgPath);
  const bin = pkg.bin["codex-acp"];
  if (!bin) throw new Error("codex-acp has no codex-acp bin");
  return {
    ...adapterCommand(join(dirname(pkgPath), bin)),
    env: codexEnv(process.env, codexHome(folders, process.env)),
  };
}

/**
 * Codex's modes, as Meatspace's. None gives more than the mode of the same name does in Claude. Accept edits
 * has no counterpart (Codex's workspace mode also runs commands without asking), so it's left out, as is Plan:
 * a session set to either starts in Ask.
 */
const MODES = [
  {
    id: "default",
    // The machine's Ask profile, whose name is its own.
    codex: undefined,
    name: "Ask",
    description: "Reads this folder; asks before changes, the network or reading anything else",
  },
  {
    id: "auto",
    codex: "agent",
    name: "Auto",
    description: "Works in the folder without network; Codex reviews anything beyond it",
  },
  {
    id: "bypassPermissions",
    codex: "agent-full-access",
    name: "Bypass permissions",
    description: "Never asks",
  },
];

const ourModeId = (codex: string, askMode: string) =>
  codex === askMode ? "default" : (MODES.find((m) => m.codex === codex)?.id ?? codex);

/** Codex can't take tools away, so a role with a tool list gets the mode that asks. */
const isRestricted = (role: SessionRole | undefined) => !!role?.tools;

function modes(state: acp.SessionModeState | undefined, role: SessionRole | undefined, askMode: string) {
  if (!state) return undefined;
  const offered = new Set(state.availableModes.map((m) => m.id));
  // Without it the adapter runs the session in another, looser mode.
  if (!offered.has(askMode)) throw new Error("Codex doesn't offer Meatspace's Ask mode");
  return {
    currentModeId: ourModeId(state.currentModeId, askMode),
    availableModes: MODES.filter(
      (m) => offered.has(m.codex ?? askMode) && (m.id === "default" || !isRestricted(role)),
    ).map(({ codex: _, ...mode }) => mode),
  };
}

const EFFORT_ID = "reasoning_effort";

const SESSION_ONLY = ["allow_session", "allow_for_session"];

const configOptions = (options: acp.SessionConfigOption[] | null | undefined) =>
  options?.map((o) => (o.id === EFFORT_ID ? { ...o, id: "effort" } : o));

/** A command's output is kept to its end, this much of it. */
const OUTPUT_LIMIT = 20_000;

type OutputDelta = { _meta?: { terminal_output_delta?: { data?: string }; terminal_exit?: unknown } | null };

/** Codex streams a command's output beside the tool call, as a terminal: here it's the call's text, as Claude's is. */
function commandOutput(update: acp.SessionUpdate, outputs: Map<string, string>): acp.SessionUpdate {
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return update;
  const meta = (update as OutputDelta)._meta;
  const content = update.content?.filter((c) => c.type !== "terminal");
  const delta = meta?.terminal_output_delta?.data;
  const text = delta === undefined ? undefined : ((outputs.get(update.toolCallId) ?? "") + delta).slice(-OUTPUT_LIMIT);
  if (text !== undefined) outputs.set(update.toolCallId, text);
  if (meta?.terminal_exit) outputs.delete(update.toolCallId);
  if (text !== undefined)
    return { ...update, content: [{ type: "content", content: { type: "text", text: fenced(text) } }] };
  return update.content ? { ...update, content } : update;
}

const fenced = (text: string) => {
  const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${fence}\n${text.replace(/\n$/, "")}\n${fence}`;
};

type Skills = Map<string, string>;

/** `skills` holds the skills' names and descriptions: Codex lists them as `$name`, here they're `/name` like any command. */
function update(
  { sessionId, update }: acp.SessionNotification,
  skills: Skills,
  outputs: Map<string, string>,
  own: Skills,
  askMode: string,
): acp.SessionNotification | undefined {
  if (isContext({ sessionId, update })) return undefined;
  if (update.sessionUpdate === "config_option_update")
    return { sessionId, update: { ...update, configOptions: configOptions(update.configOptions) ?? [] } };
  if (update.sessionUpdate === "current_mode_update")
    return { sessionId, update: { ...update, currentModeId: ourModeId(update.currentModeId, askMode) } };
  // Codex's title is the first prompt's start, briefing and all.
  if (update.sessionUpdate === "session_info_update") return { sessionId, update: { ...update, title: undefined } };
  // Signing out would sign the whole machine's Codex out.
  if (update.sessionUpdate === "available_commands_update")
    return {
      sessionId,
      update: { ...update, availableCommands: ownCommands(update.availableCommands, skills, own) },
    };
  return { sessionId, update: commandOutput(update, outputs) };
}

/** `own` takes the skills this list names. */
function ownCommands(commands: readonly acp.AvailableCommand[], skills: Skills, own: Skills) {
  const listed = commands
    .filter((c) => c.name !== "logout")
    .map((c) => {
      if (!c.name.startsWith("$")) return c;
      own.set(c.name.slice(1), c.description);
      return { ...c, name: c.name.slice(1) };
    });
  const names = new Set(listed.map((c) => c.name));
  const linked = [...skills].filter(([name]) => !names.has(name));
  return [...listed, ...linked.map(([name, description]) => ({ name, description }))];
}

function promptText(text: string, skills: Skills) {
  const [, name, rest = ""] = /^\/(\S+)([\s\S]*)$/.exec(text) ?? [];
  // The adapter runs it however it's spaced or cased.
  if (/^\s*\/\s*logout(\s|$)/i.test(text))
    return "The user typed /logout. Meatspace doesn't sign Codex out; tell them so.";
  return name && skills.has(name) ? `$${name}${rest}` : text;
}

type ThreadStatus = { _meta?: { codex?: { threadStatus?: { type?: string } } } | null };

/** Codex says when its thread works: that's the only sign of a turn it starts itself (an answer that came late, say). */
export function codexTurnChange(u: { sessionUpdate: string }, open: string | undefined): TurnChange | undefined {
  if (u.sessionUpdate !== "session_info_update") return turnChange(u, open);
  const type = (u as ThreadStatus)._meta?.codex?.threadStatus?.type;
  if (type === "active") return open ? undefined : { type: "start", taskId: `codex-turn-${Date.now()}` };
  if (!open || (type !== "idle" && type !== "systemError")) return undefined;
  return { type: "end", failed: type === "systemError" };
}

/** Codex on `machine`; `instructions` is what every session is told about Meatspace. */
export function codexCli(machine: CodexMachine, instructions: () => string): AgentCli {
  const askMode = `permission-profile:${machine.askProfile}`;
  // The linked skills, the same for every session, and those of each one's folder as Codex lists them.
  let linkedSkills: Skills = new Map();
  const listed = new Map<string, Skills>();
  const skillsOf = (sessionId: string) => new Map([...linkedSkills, ...(listed.get(sessionId) ?? [])]);
  const outputs = new Map<string, string>();
  return {
    id: "codex",
    // asyncTasks: background terminals are reported like Claude's background work. compaction: so it's told apart.
    clientCapabilities: {
      elicitation: { form: {} },
      session: { compaction: {} },
      _meta: { ...ASYNC_TASKS_CAPABILITY_META, terminal_output_delta: true },
    } as acp.ClientCapabilities,
    needsContext: true,
    sessionParams: ({ cwd, role, skillOverrides = {} }) => {
      const { params, skills } = machine.session(cwd, {
        instructions: instructions(),
        ...(role && { role: role.prompt }),
        skillOverrides,
      });
      linkedSkills = new Map(skills.map((skill) => [skill.name, skill.description ?? ""]));
      return params;
    },
    promptText: (text, sessionId) => promptText(text, skillsOf(sessionId)),
    // A role's model names a Claude model.
    roleModel: () => undefined,
    effortId: EFFORT_ID,
    configOptions,
    modes: (state, role) => modes(state, role, askMode),
    agentModeId: (id) => MODES.find((m) => m.id === id && m.codex)?.codex ?? (id === "default" ? askMode : id),
    // Claude's Accept edits or Plan, carried over by a switch or a role.
    startMode: (id) => (MODES.some((m) => m.id === id) ? id : "default"),
    update: (notification) => {
      const own: Skills = new Map();
      const read = update(notification, linkedSkills, outputs, own, askMode);
      if (notification.update.sessionUpdate === "available_commands_update") listed.set(notification.sessionId, own);
      return read;
    },
    turnChange: codexTurnChange,
    // "Always" answers are kept for good, for every space: only those that end with the session are offered.
    permissionOptions: (options) =>
      options.filter((o) => o.kind !== "allow_always" || SESSION_ONLY.includes(o.optionId)),
    check: async (ask) => {
      const status = await ask<{ state?: string; accounts?: { label?: string }[] }>("auth/status");
      const chatGpt = status.state === "authenticated" && status.accounts?.some((a) => a.label?.startsWith("ChatGPT"));
      if (!chatGpt && status.state !== "unauthenticated")
        throw new Error("Codex isn't using a ChatGPT login: Meatspace doesn't run it on an API key");
    },
  };
}
