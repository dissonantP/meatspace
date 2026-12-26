import type { AgentManager } from "../agents/manager";
import { isRemote } from "../agents/off-machine";
import { noteRun, workflowCommand, workflowNews, workflowReminder } from "../flows/context";
import { SessionFlows } from "../flows/session";
import type { FlowStore } from "../flows/store";
import type { RoleStore } from "../roles/store";
import type { TaskLists } from "../spaces/task-list";
import { taskListNews } from "./task-list";

export type ContextOptions = {
  agents: AgentManager;
  roles: RoleStore;
  /** The user's workflows; left out by tests that don't use them. */
  flows?: FlowStore | undefined;
  /** The spaces' task lists; left out by tests that don't use them. */
  taskLists?: TaskLists | undefined;
};

/**
 * What a session is told beside its prompts: news of the user's workflows and the one a `/name` asks for,
 * its space's task list, and after a compaction what it may have lost. Claude Code's hooks ask for these through our tools
 * (./tools.ts); an agent CLI without them is given them by the AgentManager.
 */
export function sessionContext({ agents, roles, flows, taskLists }: ContextOptions) {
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
  /** The workflows the session may be given; all that follows reads them through this. */
  const seenBy = (id: string, all: FlowStore) => new SessionFlows(all, isRemote(agents.get(id)));
  const join = (parts: (string | undefined)[]) => parts.filter(Boolean).join("\n\n") || undefined;
  const taskList = (id: string) => taskListNews(taskLists, agents.get(id));
  return {
    followed,
    flowSession,
    seenBy,
    prompt(id: string, prompt: string): string | undefined {
      if (!flows) return taskList(id);
      const following = followed(id);
      const seen = seenBy(id, flows);
      noteRun(seen, prompt, following);
      return join([
        workflowNews(seen, agents.workflowsTold(id), cliOf(id)),
        workflowCommand(seen, roles, prompt, agents.commands(id), following, flowSession(id)),
        taskList(id),
      ]);
    },
    compacted(id: string): string | undefined {
      if (!flows) return taskList(id);
      const told = agents.workflowsTold(id);
      told.set(undefined);
      const seen = seenBy(id, flows);
      return join([
        workflowNews(seen, told, cliOf(id)),
        workflowReminder(seen, agents.workflowFollowed(id), cliOf(id)),
        taskList(id),
      ]);
    },
  };
}
