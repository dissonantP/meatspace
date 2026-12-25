import type { AgentCliId, Role } from "@meatspace/shared";
import { readAgents, runsAsCodexAgent } from "./codex-agents";

/**
 * How each agent CLI is told to follow one of the user's workflows: what differs between them in its
 * instructions, which are otherwise one text (see ../../flows/prompt.ts).
 */
export type CliWorkflows = {
  /** CC Workflow Studio's name for it, for the export of the steps. */
  provider: "claude-code" | "codex";
  /** The tool it asks the user with. */
  ask: string;
  /** What it does with a step that takes long (a subagent, a slow command), so the chat isn't held. */
  longWork: string;
  /** How it keeps such a step in the turn instead, as a scheduled run must. */
  foreground: string;
  /** Whether it takes the models and tools a flow names, which are Claude's. */
  flowNames: boolean;
  /** The export's instructions, in its tool names. */
  steps(instructions: string): string;
  /** Who runs a step with no role: the flow's built-in agent and model, if any. */
  stepRunner(builtInType: string | undefined, model: string | undefined): string;
  /** How it starts the role of a step, in a session in mode `mode`; `agentsDir` holds the roles' files. */
  roleRunner(role: Role, agentsDir: string, mode: string | undefined): string;
};

const model = (name?: string) => (name && name !== "inherit" ? ` (model \`${name}\`)` : "");

export const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

const claude: CliWorkflows = {
  provider: "claude-code",
  ask: "the AskUserQuestion tool",
  longWork:
    "So the chat isn't held, also end your turn during long work: start every subagent, and any slow command, with run_in_background: true, briefly say which step is running and what later steps need from earlier ones, and end your turn. You're told when it finishes: take its result and carry on from that step, whatever was talked about meanwhile. Short commands and other quick steps stay in the turn.",
  foreground:
    "keep the turn open until its subagents and commands finish (subagents with run_in_background: false; wait in the turn on a command too long for the foreground)",
  flowNames: true,
  steps: (instructions) => instructions,
  stepRunner: (builtInType, name) =>
    `${builtInType ? `the \`${builtInType}\` agent` : "a general-purpose subagent"}${model(name)}`,
  roleRunner: (role) =>
    `Start the \`${role.id}\` agent (Agent tool, subagent_type \`${role.id}\`) with the step's prompt. If there's no such agent type here, start a general-purpose subagent${model(role.model)} with these instructions before the prompt:\n\n${quoted(role.prompt)}`,
};

/** The modes that start a Codex session in Ask, where nothing changes without the user's yes. */
const CODEX_ASK_MODES = ["default", "acceptEdits", "plan"];

const codex: CliWorkflows = {
  provider: "codex",
  ask: "the request_user_input tool",
  // Codex spawns no subagent unless it's asked for one. And nothing starts a turn of its own when a subagent or a
  // command finishes (Codex 0.180: a subagent's notice has `trigger_turn: false`), so it has to wait in the turn.
  longWork:
    "Running this workflow is the user asking for its subagents. Nothing wakes you when a subagent or command finishes after your turn has ended, so stay in the turn until it has: wait for a subagent with wait_agent, and for a command to exit, before going on.",
  foreground: "keep the turn open until its subagents and commands finish",
  flowNames: false,
  // The export's legend calls the question tool by a name Codex doesn't have.
  steps: (instructions) =>
    instructions.replace("Use the ask_user_question tool to", "Use the request_user_input tool to"),
  stepRunner: () => "a subagent with spawn_agent",
  roleRunner: (role, agentsDir, mode) => {
    const { id } = role;
    const agent = readAgents(agentsDir).find((a) => a.id === id);
    if (runsAsCodexAgent(agent ?? role))
      // A machine with its own agents may not have it: only an unlimited one can be stood in for.
      return `Start the \`${id}\` agent (spawn_agent, agent_type \`${id}\`) with the step's prompt. If there's no such agent type here, ${
        role.tools || agent?.disallowed.length
          ? "tell the user instead of running it."
          : `start a subagent with these instructions before the prompt:\n\n${quoted(role.prompt)}`
      }`;
    // It is limited in a way (nothing that changes, plan mode, hooks) a subagent is only held to in Ask.
    if (!CODEX_ASK_MODES.includes(mode ?? ""))
      return `This step's role, \`${id}\`, is limited in a way Codex can only hold it to in Ask mode: tell the user to switch this space to Ask, instead of running it.`;
    return `Start a subagent with spawn_agent, with these instructions before the step's prompt:\n\n${quoted(role.prompt)}`;
  },
};

export const CLI_WORKFLOWS: Record<AgentCliId, CliWorkflows> = { claude, codex };
