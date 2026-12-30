import type { ReplySettings } from "@meatspace/shared";
import type { Once } from "../agents/holder/current-call";
import type { AgentManager } from "../agents/manager";
import { isRemote } from "../agents/off-machine";
import { noteRun, workflowCommand, workflowNews, workflowReminder } from "../flows/context";
import { SessionFlows, sessionReader } from "../flows/session";
import type { FlowStore } from "../flows/store";
import { chatOnly, type MachineLevels } from "../machines/levels";
import type { Tracker } from "../requests/tracker";
import type { RoleStore } from "../roles/store";
import { formatNews } from "./reply-format";
import { trackerNews } from "./tracker-tool";

export type ContextOptions = {
  agents: AgentManager;
  roles: RoleStore;
  /** The user's workflows; left out by tests that don't use them. */
  flows?: FlowStore | undefined;
  /** The user's tasks; left out by tests that don't use them. */
  tracker?: Tracker | undefined;
  /** The format the user has replies in; left out by tests that don't use it. */
  replySettings?: (() => ReplySettings) | undefined;
  /** What each other machine's agents may do; left out by tests that don't use it: chat only. */
  levels?: MachineLevels;
};

const atOnce: Once = (told) => told();

/** `kept`, set only `once`; what reads it here sees it at once. */
function keptOnce<G, S extends G>(kept: { get: () => G; set: (value: S) => void }, once: Once) {
  let now = kept.get();
  return {
    get: () => now,
    set: (value: S) => {
      now = value;
      once(() => kept.set(value));
    },
  };
}

/**
 * What a session is told beside its prompts: news of the user's workflows and the one a `/name` asks for,
 * its space's tasks, and after a compaction what it may have lost. Claude Code's hooks ask for these through our tools
 * (./tools.ts); an agent CLI without them is given them by the AgentManager.
 */
export function sessionContext({ agents, roles, flows, tracker, replySettings, levels = chatOnly() }: ContextOptions) {
  // What a session is given, its space counts as using.
  const followed = (id: string, once: Once = atOnce) => {
    const following = agents.workflowFollowed(id);
    return keptOnce(
      {
        get: following.get,
        set: (next: Parameters<typeof following.set>[0]) => {
          following.set(next);
          const session = agents.get(id);
          if (!session?.spaceId || !flows) return;
          // A use lets a machine without full access change a workflow, so what it follows is kept apart.
          const record = isRemote(session) && !levels.trusted(session) ? flows.follows : flows.uses;
          record.add(session.spaceId, next.id);
        },
      },
      once,
    );
  };
  const cliOf = (id: string) => agents.get(id)?.cli ?? "claude";
  const flowSession = (id: string) => ({ cli: cliOf(id), mode: agents.get(id)?.modes?.currentModeId });
  /** The workflows the session may be given; all that follows reads them through this. */
  const seenBy = (id: string, all: FlowStore) => new SessionFlows(all, sessionReader(levels, agents.get(id)));
  const join = (parts: (string | undefined)[]) => parts.filter(Boolean).join("\n\n") || undefined;
  const tasks = (id: string, once: Once) => trackerNews(tracker, levels, agents.get(id), once);
  const format = (id: string, once: Once) =>
    replySettings && formatNews(replySettings(), keptOnce(agents.replyFormatTold(id), once));
  /** A compaction may have lost a change the session was told of. */
  const forgetFormat = (id: string, once: Once) => {
    if (!replySettings) return;
    const told = keptOnce(agents.replyFormatTold(id), once);
    if (told.get()) told.set("stale");
  };
  return {
    followed,
    flowSession,
    seenBy,
    /** `once` runs what it's given when the agent has what this gives; so for `compacted`. */
    prompt(id: string, prompt: string, once: Once = atOnce): string | undefined {
      if (!flows) return join([format(id, once), tasks(id, once)]);
      const following = followed(id, once);
      const seen = seenBy(id, flows);
      noteRun(seen, prompt, following);
      return join([
        workflowNews(seen, keptOnce(agents.workflowsTold(id), once), cliOf(id)),
        workflowCommand(seen, roles, prompt, agents.commands(id), following, flowSession(id)),
        format(id, once),
        tasks(id, once),
      ]);
    },
    compacted(id: string, once: Once = atOnce): string | undefined {
      forgetFormat(id, once);
      if (!flows) return join([format(id, once), tasks(id, once)]);
      const told = keptOnce(agents.workflowsTold(id), once);
      told.set(undefined);
      const seen = seenBy(id, flows);
      return join([
        workflowNews(seen, told, cliOf(id)),
        workflowReminder(seen, keptOnce(agents.workflowFollowed(id), once), cliOf(id)),
        format(id, once),
        tasks(id, once),
      ]);
    },
  };
}
