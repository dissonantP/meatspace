import {
  generateExecutionInstructions,
  generateMermaidFlowchart,
  type Workflow as StudioWorkflow,
} from "@cc-wf-studio/core";
import { type AgentCliId, type FlowDefinition, type FlowNode, RoleId } from "@meatspace/shared";
import { CLI_WORKFLOWS, quoted } from "../agents/cli/workflows";
import type { RoleStore } from "../roles/store";

type RoleStep = Extract<FlowNode, { type: "subAgent" }>;

/** How a session follows a flow; the steps themselves come from CC Workflow Studio's own export. */
const rules = (
  cli: AgentCliId,
) => `This is one of the user's workflows. Follow the flowchart from Start to End yourself, one step at a time; there's no engine.

- Keep each step's output and pass it to the steps after it: put it in their prompts (a subagent sees only what you give it) and use it in branch conditions.
- At an ask step, use ${CLI_WORKFLOWS[cli].ask}, and put the output it's about into the question, so the user can answer without looking anywhere else. Wait for the answer, then follow that option's arrow.
- Start each sub-agent step as its "Who runs each sub-agent step" entry below says.
- End your turn only at End or where these rules say. When the workflow has to wait for the user in ordinary chat (e.g. an interview, one question per turn), end it, and carry on from that step when they answer.
- ${CLI_WORKFLOWS[cli].longWork}
- A scheduled task's run is the exception: it counts as done once your turn ends. So end it only at End: ${CLI_WORKFLOWS[cli].foreground}, and put every question for the user to them with ${CLI_WORKFLOWS[cli].ask}, even where a step says to ask in chat.`;

/** Who a flow's instructions are written for. */
export type FlowSession = { cli: AgentCliId; mode?: string | undefined };
export const CLAUDE_SESSION: FlowSession = { cli: "claude" };

/** What a session is given to follow `flow`: the rules, the chart, each step and who runs it. */
export function flowPrompt(
  flow: FlowDefinition,
  roles: Pick<RoleStore, "get" | "dir">,
  session = CLAUDE_SESSION,
  /** Without what's the same for every flow, for the user to read one. */
  { bare = false } = {},
): string {
  const { cli } = session;
  const { provider, steps, flowNames } = CLI_WORKFLOWS[cli];
  const roleSteps = flow.nodes.filter((n) => n.type === "subAgent");
  const nodes = flow.nodes.map((n) => forStudio(n, flowNames));
  const studio = { ...flow, nodes } as unknown as StudioWorkflow;
  return [
    `# Workflow: ${flow.name}`,
    flow.description,
    !bare && rules(cli),
    // Its concise labels are each step's own name; the detailed ones are a prompt's first words and "Conditional Branch".
    generateMermaidFlowchart({ ...studio, labelMode: "concise" }),
    steps(named(generateExecutionInstructions(studio, { provider, highlightEnabled: false }), flow)),
    roleSteps.length &&
      ["## Who runs each sub-agent step", ...roleSteps.map((n) => runner(n, roles, session))].join("\n\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * A step as Studio's export takes it. An if/else or switch is named by what it decides, an ask step by its question. A sub-agent
 * step is named after its node, which the editor often leaves unnamed; a role's step takes its model
 * and tools from the role, not from the copy the editor made of them (with a model of its own when the
 * role has none). Which built-in agent runs it is left to `runner`: the export would also have the
 * session run several of them in parallel.
 */
function forStudio(node: FlowNode, flowNames: boolean) {
  if (node.type === "ifElse" || node.type === "switch") {
    const { evaluationTarget } = node.data;
    return evaluationTarget ? { ...node, data: { ...node.data, label: evaluationTarget } } : node;
  }
  if (node.type === "askUserQuestion") return { ...node, data: { ...node.data, label: node.data.questionText } };
  if (node.type !== "subAgent") return node;
  const id = roleIdOf(node);
  const bare = id || !flowNames;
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
export function roleIdOf(node: RoleStep) {
  const id = node.data.commandFilePath?.match(/^role:(.+)$/)?.[1];
  return id && RoleId.safeParse(id).success ? id : undefined;
}

/**
 * Who runs a step. A role's instructions are read now and included, since the session may be on a
 * machine that doesn't have the role; a role described in the flow is never written to a file.
 */
function runner(node: RoleStep, roles: Pick<RoleStore, "get" | "dir">, { cli, mode }: FlowSession) {
  const heading = `### ${node.id}`;
  const { stepRunner, roleRunner } = CLI_WORKFLOWS[cli];
  const id = roleIdOf(node);
  if (!id) {
    const who = stepRunner(node.data.builtInType && String(node.data.builtInType), node.data.model);
    const role = node.data.agentDefinition?.trim();
    return `${heading}\n\nStart ${who} with the step's prompt${
      role ? `, after these instructions:\n\n${quoted(role)}` : "."
    }`;
  }
  const role = roles.get(id);
  if (!role || "error" in role)
    return `${heading}\n\nThis step's role, \`${id}\`, is missing or broken: tell the user instead of running it.`;
  return `${heading}\n\n${roleRunner(role, roles.dir, mode)}`;
}
