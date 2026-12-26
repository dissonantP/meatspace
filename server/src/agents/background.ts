import type { AgentSession } from "@meatspace/shared";
import {
  type BackgroundTask,
  backgroundAgentOf,
  backgroundSubagentOf,
  endedSubagentIds,
  endedTaskIds,
  finishedSubagents,
  SUBAGENT_TASK_TYPE,
} from "./async-tasks";

type Update = { sessionUpdate: string };
type Call = { toolCallId?: string; title?: string | null; status?: string | null };

/**
 * The background work of a loaded session: while some runs it's idle but waiting, and mustn't sleep. Background
 * subagents are tasks like the adapter's, though it reports neither their start nor their end (see ./async-tasks.ts).
 */
export class BackgroundWork {
  /** The running tasks, by id. */
  private readonly tasks = new Map<string, { type?: string | undefined; description?: string | undefined }>();
  /** Every subagent launch there was: the call that made it keeps getting updates, which mustn't start it again. */
  private readonly launched = new Set<string>();
  /** The titles of the tool calls that are running, by call id. */
  private readonly titles = new Map<string, string>();
  /** What each background agent was launched for, by agent id, for when it's resumed. */
  private readonly agents = new Map<string, string>();

  get running(): string[] {
    return [...this.tasks.keys()];
  }

  has(taskId: string): boolean {
    return this.tasks.has(taskId);
  }

  /** What the session shows of it. */
  get shown(): Pick<AgentSession, "background" | "backgroundWork"> {
    const work = [...this.tasks].map(([id, task]) => ({ id, ...task }));
    return { background: work.length || undefined, backgroundWork: work.length ? work : undefined };
  }

  /** A task started or ended. */
  apply(t: BackgroundTask) {
    if (t.state !== "running") return void this.tasks.delete(t.taskId);
    this.tasks.set(t.taskId, { type: t.taskType, description: t.description });
    if (t.taskType === SUBAGENT_TASK_TYPE) this.launched.add(t.taskId);
    if (t.agentId && t.description) this.agents.set(t.agentId, t.description);
  }

  /** A tool call's title or status, as an update or the log gives it. */
  noteCall(call: Call) {
    if (!call.toolCallId) return;
    if (call.status === "completed" || call.status === "failed") this.titles.delete(call.toolCallId);
    else if (call.title && call.title !== "Task") this.titles.set(call.toolCallId, call.title);
  }

  /** The tasks an update starts or ends that the adapter doesn't report as such; `apply` takes them in. */
  changesIn(update: Update): BackgroundTask[] {
    const changes: BackgroundTask[] = [];
    const agentId = backgroundAgentOf(update)?.agentId;
    const launch = backgroundSubagentOf(update) ?? this.agentLaunch(update);
    this.noteCall(update as Call);
    if (launch?.state === "running" ? !this.launched.has(launch.taskId) : launch && this.has(launch.taskId))
      changes.push({ ...(launch as BackgroundTask), ...(agentId && { agentId }) });
    else if (agentId && !this.agents.has(agentId)) {
      // A launch known from its call: only its result names the agent, which a resumption goes by.
      const taskId = (update as Call).toolCallId ?? "";
      const task = this.tasks.get(taskId);
      if (task?.description)
        changes.push({
          type: "background_task",
          taskId,
          state: "running",
          taskType: SUBAGENT_TASK_TYPE,
          description: task.description,
          agentId,
        });
    }
    const text = userTextOf(update);
    const subagents = new Map(
      [...this.tasks].flatMap(([id, t]) => (t.type === SUBAGENT_TASK_TYPE ? [[id, t.description ?? ""]] : [])),
    );
    const ended = new Set([
      ...finishedSubagents(update, subagents),
      ...endedSubagentIds(text).filter((id) => subagents.has(id)),
      // A shell or Monitor that ended on its own (a Monitor by its timeout) may get no update from the adapter.
      ...[...endedTaskIds(text)].filter((id) => this.has(id)),
    ]);
    for (const taskId of ended) changes.push({ type: "background_task", taskId, state: "completed" });
    return changes;
  }

  /** The launch (or resumption, by SendMessage) of an agent Claude Code runs in the background, if the update is its result. */
  private agentLaunch(update: Update): BackgroundTask | undefined {
    const agent = backgroundAgentOf(update);
    const { toolCallId: taskId, title } = update as Call;
    if (!agent || !taskId) return undefined;
    const ownTitle = title && title !== "Task" ? title : this.titles.get(taskId);
    const description = agent.resumed ? this.agents.get(agent.agentId) : ownTitle;
    if (!description) return undefined;
    return { type: "background_task", taskId, state: "running", taskType: SUBAGENT_TASK_TYPE, description };
  }
}

function userTextOf(update: Update): string {
  const { content } = update as { content?: { type?: string; text?: string } };
  return update.sessionUpdate === "user_message_chunk" && content?.type === "text" ? (content.text ?? "") : "";
}
