import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type RoleFields, RoleId } from "@meatspace/shared";
import { parseRole } from "../../roles/format";
import { HELD_REFUSAL, refusedWhileHeld } from "../held";

/**
 * Claude Code's agents (`<claude>/agents/<id>.md`) as Codex's, so `spawn_agent` takes their names as `agent_type`.
 * Written from those files before each session: there's no second copy to keep.
 *
 * A Codex agent has its session's sandbox and tools, whatever its file says. So a limited one is held by a hook
 * (see `guardConfig`) to a list: the shell, its Claude agent's edit, web and MCP tools, and nothing else, spawning
 * another agent included. The shell is the one thing that can't be held back by name, so an agent that may not
 * change anything at all isn't written.
 */

type Agent = RoleFields & { id: string; disallowed: string[]; hooks: boolean };

/** Whether Claude's `tools` and `disallowedTools` leave an agent the tool. */
const has = (tools: string[] | undefined, disallowed: string[], name: string) =>
  (!tools || tools.includes(name)) && !disallowed.includes(name);

/**
 * Whether Codex can hold the agent to what Claude gives it, in any mode. An agent's own hooks, and a disallowed
 * pattern such as `Bash(rm:*)`, limit it further and can't be carried over.
 */
export const runsAsCodexAgent = ({
  tools,
  permissionMode,
  disallowed = [],
  hooks = false,
}: Pick<RoleFields, "tools" | "permissionMode"> & { disallowed?: string[]; hooks?: boolean }) =>
  permissionMode !== "plan" &&
  !hooks &&
  !disallowed.some((name) => name.includes("(")) &&
  ["Bash", "Edit", "Write"].some((name) => has(tools, disallowed, name));

export function readAgents(folder: string): Agent[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  return names.sort().flatMap((file) => {
    const id = file.slice(0, -".md".length);
    if (!file.endsWith(".md") || !RoleId.safeParse(id).success) return [];
    try {
      const { fields, doc } = parseRole(readFileSync(join(folder, file), "utf8"));
      const data = (doc.toJS() ?? {}) as { disallowedTools?: unknown; hooks?: unknown };
      const listed = data.disallowedTools ?? [];
      const disallowed = (Array.isArray(listed) ? listed.map(String) : String(listed).split(","))
        .map((t) => t.trim())
        .filter(Boolean);
      return [{ ...fields, id, disallowed, hooks: data.hooks !== undefined }];
    } catch {
      return [];
    }
  });
}

/** A TOML string: JSON's escapes are TOML's, but for DEL, which TOML also wants escaped. */
const toml = (text: string) => JSON.stringify(text).replaceAll("\u007f", "\\u007f");

/** What the hook holds each agent to: `true` is nothing but its session. One that isn't here is refused. */
type Limits = Record<string, true | { shell: boolean; edit: boolean; web: boolean; mcp: true | string[] }>;

/** Codex's own agent types; `default` is also what a subagent spawned without a type is. */
const BUILT_IN = ["default", "explorer", "worker"];

/** Writes `text` in one step, if the file doesn't hold it already: a running session may be reading it. */
function put(home: string, file: string, text: string) {
  if (existsSync(file) && readFileSync(file, "utf8") === text) return;
  const temp = join(home, `.${randomUUID()}.tmp`);
  writeFileSync(temp, text);
  renameSync(temp, file);
}

/** Writes the agents into Meatspace's Codex folder, and returns what a session is told about them. */
export function syncAgents(claudeDir: string, home: string): string | undefined {
  const agents = readAgents(join(claudeDir, "agents"));
  const usable = agents.filter(runsAsCodexAgent);
  const folder = join(home, "agents");
  mkdirSync(folder, { recursive: true });
  const limits: Limits = Object.fromEntries([...BUILT_IN, ...usable.map((a) => a.id)].map((id) => [id, true]));
  const files = new Map<string, string>();
  for (const { id, description, prompt, tools, disallowed } of usable) {
    const lines = [
      `name = ${toml(id)}`,
      `description = ${toml(description || id)}`,
      `developer_instructions = ${toml(prompt.trim() || description || id)}`,
    ];
    if (tools || disallowed.length) {
      lines.push("[features]", "apps = false", "plugins = false", "request_permissions_tool = false");
      if (!has(tools, disallowed, "Bash")) lines.push("shell_tool = false");
      const noMcp = disallowed.some((t) => t.startsWith("mcp__"));
      limits[id] = {
        shell: has(tools, disallowed, "Bash"),
        edit: has(tools, disallowed, "Edit") || has(tools, disallowed, "Write"),
        web: has(tools, disallowed, "WebSearch") || has(tools, disallowed, "WebFetch"),
        mcp: noMcp ? [] : tools ? tools.filter((t) => t.startsWith("mcp__")) : true,
      };
    }
    files.set(`${id}.toml`, `${lines.join("\n")}\n`);
  }
  // The limits first, so that no agent is there before what holds it.
  put(home, join(home, LIMITS), JSON.stringify(limits));
  for (const [name, text] of files) put(home, join(folder, name), text);
  for (const name of readdirSync(folder)) if (!files.has(name)) rmSync(join(folder, name), { force: true });
  if (!agents.length) return undefined;
  const without = agents.filter((a) => !runsAsCodexAgent(a)).map((a) => a.id);
  return [
    usable.length &&
      "The user's agents are agent types for spawn_agent, by name (without this conversation's history: fork_turns \"none\", or where the tool has fork_context instead, false). Where the user's instructions, a skill or a workflow say to use one, that is the user asking you to spawn it.",
    without.length &&
      `These agents of the user's are limited in a way a Codex subagent can't be held to: ${without.join(", ")}. Don't spawn them; start_worker with that role runs one.`,
  ]
    .filter(Boolean)
    .join("\n");
}

const LIMITS = "agent-limits.json";
const GUARD = "agent-guard.mjs";
const MATCHER = ".*";
const TIMEOUT_S = 30;

/**
 * Run before every tool call; exit 2 refuses it. Only a subagent has an `agent_type`. `Bash` is Codex's shell and
 * `wait` its code mode's wait for a script; the others named change nothing.
 */
const guardScript = () => `import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
${refusedWhileHeld.toString()}
const { agent_type: agent, tool_name: tool, tool_input: input, session_id: session } = JSON.parse(readFileSync(0, "utf8"));
// A held session, and while any is, every subagent: whose it is can't be told.
const flags = join(import.meta.dirname, "held");
let files = [];
try {
  files = readdirSync(flags);
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const own = session + ".json";
const held = files.includes(own) ? JSON.parse(readFileSync(join(flags, own), "utf8")) : undefined;
if (held ? refusedWhileHeld(held, tool, input) : agent && files.some((f) => f.endsWith(".json"))) {
  console.error(${JSON.stringify(HELD_REFUSAL)});
  process.exit(2);
}
const limits = JSON.parse(readFileSync(join(import.meta.dirname, "${LIMITS}"), "utf8"));
const limited = agent && (Object.hasOwn(limits, agent) ? limits[agent] : { mcp: [], none: true });
if (limited && limited !== true) {
  const { none, shell, edit, web, mcp } = limited;
  const allowed = tool.startsWith("mcp__")
    ? mcp === true || mcp.some((m) => tool === m || tool.startsWith(m + "__"))
    : (!none && ["wait", "view_image", "update_plan"].includes(tool)) || (shell && tool === "Bash") || (edit && tool === "apply_patch") || (web && tool === "webrun");
  if (!allowed) {
    console.error("The " + agent + " agent doesn't have " + tool + ".");
    process.exit(2);
  }
}
`;

/**
 * Writes the hook's script into Codex's folder `home` and returns its part of config.toml, trusted there (Codex
 * skips a hook that isn't): the hash is Codex 0.180's, of the hook as written. A hook that fails refuses.
 */
export function guardConfig(home: string): string[] {
  const script = join(home, GUARD);
  put(home, script, guardScript());
  // What running sessions are held to stays; a new folder refuses every subagent until its first session.
  if (!existsSync(join(home, LIMITS))) put(home, join(home, LIMITS), "{}");
  const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`;
  // Keys in order, as Codex sorts them.
  const identity = {
    event_name: "pre_tool_use",
    hooks: [{ async: false, command, onFailure: "block", timeout: TIMEOUT_S, type: "command" }],
    matcher: MATCHER,
  };
  const hash = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return [
    "[[hooks.PreToolUse]]",
    `matcher = ${toml(MATCHER)}`,
    "[[hooks.PreToolUse.hooks]]",
    `type = "command"`,
    `command = ${toml(command)}`,
    `timeout = ${TIMEOUT_S}`,
    `onFailure = "block"`,
    `[hooks.state.${toml(`${join(realpathSync(home), "config.toml")}:pre_tool_use:0:0`)}]`,
    `trusted_hash = "sha256:${hash}"`,
  ];
}
