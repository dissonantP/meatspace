import {
  generateExecutionInstructions,
  generateMermaidFlowchart,
  type Workflow as StudioWorkflow,
} from "@cc-wf-studio/core";
import { type AgentCliId, type FlowDefinition, type FlowNode, RoleId } from "@meatspace/shared";
import { isRestricted } from "../agents/cli/codex";
import type { RoleStore } from "../roles/store";

type RoleStep = Extract<FlowNode, { type: "subAgent" }>;

/** How an agent CLI is told to ask the user and to run a subagent, by the tools it has. */
const HOW = {
  claude: {
    provider: "claude-code",
    ask: "the AskUserQuestion tool",
    subagents:
      "Run each subagent in the foreground (run_in_background: false) and wait for its result before going on.",
  },
  // Codex spawns no subagent unless it's asked for one.
  codex: {
    provider: "codex",
    ask: "the request_user_input tool",
    subagents:
      "Running this workflow is the user asking for its subagents. After spawn_agent, wait with wait_agent for the result before going on.",
  },
} as const;

/** How a session follows a flow; the steps themselves come from CC Workflow Studio's own export. */
const rules = (
  cli: AgentCliId,
) => `This is one of the user's workflows. Follow the flowchart from Start to End yourself, one step at a time; there's no engine.

- Keep each step's output and pass it to the steps after it: put it in their prompts (a subagent sees only what you give it) and use it in branch conditions.
- At an ask step, use ${HOW[cli].ask}, and put the output it's about into the question, so the user can answer without looking anywhere else. Wait for the answer, then follow that option's arrow.
- Start each sub-agent step as its "Who runs each sub-agent step" entry below says.
- ${HOW[cli].subagents} Never end your turn to wait for a subagent or background work.
- End your turn only at End, or when the workflow has to wait for the user in ordinary chat (e.g. an interview, one question per turn). When they answer, carry on from that step.
- A scheduled task's run is the exception to that: it counts as done once your turn ends, so end it only at End, and put every question for the user to them with ${HOW[cli].ask}, even where a step says to ask in chat.`;

/** Who a flow's instructions are written for. */
export type FlowSession = { cli: AgentCliId; mode?: string | undefined };
export const CLAUDE_SESSION: FlowSession = { cli: "claude" };

/** The modes that start a Codex session in Ask, where nothing changes without the user's yes. */
const ASK_MODES = ["default", "acceptEdits", "plan"];

/** What a session is given to follow `flow`: the rules, the chart, each step and who runs it. */
export function flowPrompt(flow: FlowDefinition, roles: RoleStore, session = CLAUDE_SESSION): string {
  const { cli } = session;
  const { provider } = HOW[cli];
  const roleSteps = flow.nodes.filter((n) => n.type === "subAgent");
  const nodes = flow.nodes.map((n) => forStudio(n, cli));
  const studio = { ...flow, nodes } as unknown as StudioWorkflow;
  return [
    `# Workflow: ${flow.name}`,
    flow.description,
    rules(cli),
    // Its concise labels are each step's own name; the detailed ones are a prompt's first words and "Conditional Branch".
    generateMermaidFlowchart({ ...studio, labelMode: "concise" }),
    steps(named(generateExecutionInstructions(studio, { provider, highlightEnabled: false }), flow), cli),
    roleSteps.length &&
      ["## Who runs each sub-agent step", ...roleSteps.map((n) => runner(n, roles, session))].join("\n\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The export's legend calls Codex's question tool by a name it doesn't have. */
const steps = (instructions: string, cli: AgentCliId) =>
  cli === "codex"
    ? instructions.replace("Use the ask_user_question tool to", "Use the request_user_input tool to")
    : instructions;

/**
 * A step as Studio's export takes it. An if/else or switch is named by what it decides, an ask step by its question. A sub-agent
 * step is named after its node, which the editor often leaves unnamed; a role's step takes its model
 * and tools from the role, not from the copy the editor made of them (with a model of its own when the
 * role has none). Which built-in agent runs it is left to `runner`: the export would also have the
 * session run several of them in parallel.
 */
function forStudio(node: FlowNode, cli: AgentCliId) {
  if (node.type === "ifElse" || node.type === "switch") {
    const { evaluationTarget } = node.data;
    return evaluationTarget ? { ...node, data: { ...node.data, label: evaluationTarget } } : node;
  }
  if (node.type === "askUserQuestion") return { ...node, data: { ...node.data, label: node.data.questionText } };
  if (node.type !== "subAgent") return node;
  const id = roleIdOf(node);
  // Model and tool names are Claude's.
  const bare = id || cli === "codex";
  const data = { ...node.data, builtInType: undefined, ...(bare && { model: undefined, tools: undefined }) };
  return { ...node, name: node.name || id || node.id, data };
}

/** The export heads each prompt step's details with its first words; its name goes there instead. */
function named(instructions: string, flow: FlowDefinition) {
  return flow.nodes.reduce((text, node) => {
    const label = node.type === "prompt" && (node.data.label || node.name);
    if (!label) return text;
    // The export writes some ids with `_` for `-`.
    const heading = new RegExp(`^(#### ${node.id.replaceAll("-", "[-_]")})\\(.*\\)$`, "m");
    return text.replace(heading, (_, id) => `${id}(${label})`);
  }, instructions);
}

/** The role a step is linked to, if it is. Only a valid role id, as it names a file. */
function roleIdOf(node: RoleStep) {
  const id = node.data.commandFilePath?.match(/^role:(.+)$/)?.[1];
  return id && RoleId.safeParse(id).success ? id : undefined;
}

/**
 * Who runs a step. A role's instructions are read now and included, since the session may be on a
 * machine that doesn't have the role; a role described in the flow is never written to a file.
 */
function runner(node: RoleStep, roles: RoleStore, { cli, mode }: FlowSession) {
  const heading = `### ${node.id}`;
  const id = roleIdOf(node);
  if (!id) {
    const builtIn = node.data.builtInType
      ? `the \`${String(node.data.builtInType)}\` agent`
      : "a general-purpose subagent";
    // Agent types and model names are Claude's.
    const who = cli === "claude" ? `${builtIn}${model(node.data.model)}` : "a subagent with spawn_agent";
    const role = node.data.agentDefinition?.trim();
    return `${heading}\n\nStart ${who} with the step's prompt${
      role ? `, after these instructions:\n\n${quoted(role)}` : "."
    }`;
  }
  const role = roles.get(id);
  if (!role || "error" in role)
    return `${heading}\n\nThis step's role, \`${id}\`, is missing or broken: tell the user instead of running it.`;
  // Codex can't take tools from a subagent: it has what the session has.
  if (cli === "codex" && (isRestricted(role) || role.permissionMode === "plan") && !ASK_MODES.includes(mode ?? ""))
    return `${heading}\n\nThis step's role, \`${id}\`, may not change anything, which Codex can only hold it to in Ask mode: tell the user to switch this space to Ask, instead of running it.`;
  if (cli === "codex")
    return `${heading}\n\nStart a subagent with spawn_agent, with these instructions before the step's prompt:\n\n${quoted(role.prompt)}`;
  return `${heading}\n\nStart the \`${id}\` agent (Agent tool, subagent_type \`${id}\`) with the step's prompt. If there's no such agent type here, start a general-purpose subagent${model(role.model)} with these instructions before the prompt:\n\n${quoted(role.prompt)}`;
}

const model = (name?: string) => (name && name !== "inherit" ? ` (model \`${name}\`)` : "");

const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
