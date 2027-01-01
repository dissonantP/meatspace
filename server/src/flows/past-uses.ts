import { type ActivityEvent, type FlowSummary, type Space, type Task, taskLog } from "@meatspace/shared";
import type { ActivityLog } from "../activity/log";
import type { Use } from "./uses";

/**
 * The workflow uses the server's records show from before FlowUses was kept: runs and `/name` in
 * the session logs, instructions an agent fetched, workflows an agent made, and schedules that ran.
 */

export type PastRecords = {
  flows: readonly FlowSummary[];
  spaces: readonly Space[];
  sessions: readonly { id: string; spaceId?: string | undefined }[];
  tasks: readonly Task[];
  activity: Pick<ActivityLog, "events" | "sessions">;
};

const RUN = /^# Workflow: ([a-z0-9_-]+)$/gm;
/** `/name` at the start of a prompt or message. */
export const SLASH = /^\/([a-z0-9_-]+)(?=\s|$)/;
/** In a logged tool output, which is JSON as text and may be cut short. */
const FETCHED = /# Workflow: ([a-z0-9_-]+)/;
const CREATED = /status\\*": 201\b[\s\S]*?body\\*": \{[\s\S]*?id\\*": \\*"([a-z0-9_-]+)[\s\S]*?definition/;

/** The workflow names or ids a session's log shows it used. */
function mentioned(events: ActivityEvent[]): string[] {
  const tools = new Map<string, RegExp>();
  return events.flatMap((e) => {
    if (e.type === "prompt") {
      const slash = e.text.match(SLASH)?.[1];
      return [...[...e.text.matchAll(RUN)].map((m) => m[1] as string), ...(slash ? [slash] : [])];
    }
    if (e.type !== "tool_call") return [];
    // Only the call's first event names its tool; the output comes on a later one.
    if (e.name === "mcp__meatspace__get_workflow") tools.set(e.toolCallId, FETCHED);
    if (e.name === "mcp__meatspace__app_api") tools.set(e.toolCallId, CREATED);
    const found = e.output && tools.get(e.toolCallId)?.exec(e.output)?.[1];
    return found ? [found] : [];
  });
}

export function pastUses({ flows, spaces, sessions, tasks, activity }: PastRecords): Use[] {
  const flowId = (nameOrId: string) =>
    (flows.find((f) => f.name === nameOrId) ?? flows.find((f) => f.id === nameOrId))?.id;
  const spaceIds = new Set(spaces.map((s) => s.id));

  // A session since ended is forgotten: its space is the one whose schedule prompted it, or else
  // the only one working in its folder.
  const spaceOfSession = new Map<string, string>();
  const scheduled: Use[] = [];
  for (const { id, spaceId, action } of tasks) {
    const events = activity.events(taskLog(id));
    for (const e of events) if (e.type === "task_run_ended" && e.prompted) spaceOfSession.set(e.prompted, spaceId);
    if (action.kind === "workflow" && events.some((e) => e.type === "task_run_started"))
      scheduled.push({ spaceId, flowId: action.workflow });
  }
  for (const { id, spaceId } of sessions) if (spaceId) spaceOfSession.set(id, spaceId);
  const inFolder = (cwd: string) => {
    const there = spaces.filter((s) => s.settings.folder?.path === cwd);
    return there.length === 1 ? there[0]?.id : undefined;
  };

  const logged = activity.sessions().flatMap((session) => {
    const events = activity.events(session);
    const names = mentioned(events);
    if (!names.length) return [];
    const created = events.find((e) => e.type === "session_created");
    const spaceId = spaceOfSession.get(session) ?? (created && inFolder(created.cwd));
    return spaceId ? names.map((name) => ({ spaceId, flowId: flowId(name) })) : [];
  });

  return [...scheduled, ...logged].filter(
    (u): u is Use => !!u.flowId && spaceIds.has(u.spaceId) && flows.some((f) => f.id === u.flowId),
  );
}
