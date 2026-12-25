import type { AgentManager } from "../agents/manager";
import { noteRun, workflowCommand, workflowNews, workflowReminder } from "../flows/context";
import type { FlowStore } from "../flows/store";
import type { RoleStore } from "../roles/store";

export type ContextOptions = {
  agents: AgentManager;
  roles: RoleStore;
  /** The user's workflows; left out by tests that don't use them. */
  flows?: FlowStore | undefined;
};

/**
 * What a session is told beside its prompts: news of the user's workflows and the one a `/name` asks for,
 * and after a compaction what it may have lost. Claude Code's hooks ask for these through our tools
 * (./tools.ts); an agent CLI without them is given them by the AgentManager.
 */
export function sessionContext({ agents, roles, flows }: ContextOptions) {
  // What a session is given, its space counts as using.
  const followed = (id: string) => {
    const following = agents.workflowFollowed(id);
    return {
      get: following.get,
      set: (next: Parameters<typeof following.set>[0]) => {
        following.set(next);
        const space = agents.get(id)?.spaceId;
        if (space) flows?.uses.add(space, next.id);
      },
    };
  };
  const cliOf = (id: string) => agents.get(id)?.cli ?? "claude";
  const flowSession = (id: string) => ({ cli: cliOf(id), mode: agents.get(id)?.modes?.currentModeId });
  const join = (parts: (string | undefined)[]) => parts.filter(Boolean).join("\n\n") || undefined;
  return {
    followed,
    flowSession,
    prompt(id: string, prompt: string): string | undefined {
      if (!flows) return undefined;
      const following = followed(id);
      noteRun(flows, prompt, following);
      return join([
        workflowNews(flows, agents.workflowsTold(id), cliOf(id)),
        workflowCommand(flows, roles, prompt, agents.commands(id), following, flowSession(id)),
      ]);
    },
    compacted(id: string): string | undefined {
      if (!flows) return undefined;
      const told = agents.workflowsTold(id);
      told.set(undefined);
      return join([
        workflowNews(flows, told, cliOf(id)),
        workflowReminder(flows, agents.workflowFollowed(id), cliOf(id)),
      ]);
    },
  };
}
