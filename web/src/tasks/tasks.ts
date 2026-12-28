import {
  type ActivityEvent,
  ActivityPage,
  type CreateTaskRequest,
  TaskView,
  TaskViewList,
  taskLog,
} from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { ApiError, api, errorText, postJson, putJson } from "../api";

/** How often a tasks list is read again, so last runs and running ones stay current. */
const POLL_MS = 3000;

const path = (id: string) => `/api/tasks/${encodeURIComponent(id)}`;

/** The tasks (one space's, with `spaceId`), read now and every few seconds while shown; `refresh` reads them now. */
export function useTasks(spaceId?: string) {
  const [tasks, setTasks] = useState<TaskView[]>();
  const [error, setError] = useState<string>();
  const refresh = useCallback(async () => {
    try {
      const query = spaceId ? `?space=${encodeURIComponent(spaceId)}` : "";
      setTasks(TaskViewList.parse(await (await api(`/api/tasks${query}`)).json()));
      setError(undefined);
    } catch (e) {
      setError(errorText(e));
    }
  }, [spaceId]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  return { tasks, error, refresh };
}

export const getTask = async (id: string) => TaskView.parse(await (await api(path(id))).json());
export const createTask = async (req: CreateTaskRequest) =>
  TaskView.parse(await (await postJson("/api/tasks", req)).json());
export const saveTask = async (id: string, req: CreateTaskRequest) =>
  TaskView.parse(await (await putJson(path(id), req)).json());
export const deleteTask = (id: string) => api(path(id), { method: "DELETE" });
export const runTask = (id: string) => postJson(`${path(id)}/run`, {});
/** Stops the command a task is running. */
export const stopTask = (id: string) => postJson(`${path(id)}/stop`, {});
/** Saves a command for the machine its space is on now. */
export const runTaskHere = (id: string) => postJson(`${path(id)}/here`, {});

/** One run of a task: going, or how it ended, with what it gave. A skipped run never started. */
export type Run = {
  /** Its place in the task's log (its start's, or a skipped run's end's), which names it. */
  seq: number;
  /** When it started, or was skipped. */
  at: string;
  /** When it ended, if it has. */
  ended?: string;
  outcome: "running" | "ok" | "failed" | "skipped";
  output?: string;
  exitCode?: number | null;
  error?: string;
};

/** A task's runs, newest first, from its log: each start with the end that follows it. */
export function runsOf(events: ActivityEvent[]): Run[] {
  const runs: Run[] = [];
  for (const e of events) {
    if (e.type === "task_run_started") runs.push({ seq: e.seq, at: e.ts, outcome: "running" });
    else if (e.type === "task_run_ended" && e.outcome === "skipped")
      runs.push({ seq: e.seq, at: e.ts, outcome: "skipped" });
    else if (e.type === "task_run_ended") {
      const run = runs.findLast((r) => r.outcome === "running");
      if (!run) continue;
      Object.assign(run, {
        ended: e.ts,
        outcome: e.outcome,
        ...(e.output !== undefined && { output: e.output }),
        ...(e.exitCode !== undefined && { exitCode: e.exitCode }),
        ...(e.error !== undefined && { error: e.error }),
      });
    }
  }
  return runs.reverse();
}

/** The task's runs, newest first, read again whenever `version` changes (e.g. its last run). */
export function useRuns(id: string, version: unknown) {
  const [runs, setRuns] = useState<Run[]>();
  const [error, setError] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` says when to read them again.
  useEffect(() => {
    // The newest page: its most recent runs.
    api(`/api/activity/sessions/${encodeURIComponent(taskLog(id))}?latest=true`)
      .then(async (r) => {
        setRuns(runsOf(ActivityPage.parse(await r.json()).events));
        setError(undefined);
      })
      // A task that never ran has no log yet.
      .catch((e) => (e instanceof ApiError && e.status === 404 ? setRuns([]) : setError(errorText(e))));
  }, [id, version]);
  return { runs, error };
}
