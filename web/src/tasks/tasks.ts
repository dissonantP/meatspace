import {
  type ActivityEvent,
  ActivityPage,
  type CreateTaskRequest,
  linkedId,
  linkMayRun,
  TaskView,
  TaskViewList,
  taskLog,
} from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { ApiError, api, errorText, postJson, putJson } from "../api";
import { apiFor, linkedParts, ownId } from "../linked/address";
import type { Spaces } from "../spaces/spaces";

/** Whether a linked Meatspace's schedule may be written and run from here (see linkMayRun). */
export const mayRunHere = (task: TaskView, spaces: Spaces) =>
  linkMayRun(task, (id) => {
    const space = spaces.space(id);
    return !!space && !space.nameOnly;
  });

/** How often a tasks list is read again, so last runs and running ones stay current. */
const POLL_MS = 3000;

// A schedule of a linked Meatspace's space, operated from here, is known by both ids as its space is, so what's read
// and done of it goes there.

/** As `apiFor`, with `id`'s own in the path. */
const at = (id: string | undefined, rest: (own: string) => string) =>
  apiFor(id, rest(encodeURIComponent(ownId(id ?? ""))));

const path = (id: string, action = "") => at(id, (own) => `tasks/${own}${action}`);

/** A schedule as this App knows it: the one at the other end of `id`'s link, if it has one, under both ids. */
const known = (id: string | undefined, task: TaskView): TaskView => {
  const link = id === undefined ? undefined : linkedParts(id)?.link;
  if (!link) return task;
  const { output } = task;
  return {
    ...task,
    id: linkedId(link, task.id),
    spaceId: linkedId(link, task.spaceId),
    ...(output && { output: { spaceId: linkedId(link, output.spaceId) } }),
  };
};

/** The fields as the Meatspace that has the space takes them. */
const sent = (req: CreateTaskRequest): CreateTaskRequest => {
  const { spaceId, output } = req;
  return { ...req, spaceId: ownId(spaceId), ...(output && { output: { spaceId: ownId(output.spaceId) } }) };
};

const readTask = async (id: string, res: Response) => known(id, TaskView.parse(await res.json()));

/** The tasks (one space's, with `spaceId`), read now and every few seconds while shown; `refresh` reads them now. */
export function useTasks(spaceId?: string) {
  const [tasks, setTasks] = useState<TaskView[]>();
  const [error, setError] = useState<string>();
  const refresh = useCallback(async () => {
    try {
      const url = spaceId ? at(spaceId, (space) => `tasks?space=${space}`) : "/api/tasks";
      const read = TaskViewList.parse(await (await api(url)).json());
      setTasks(read.map((task) => known(spaceId, task)));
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

export const getTask = async (id: string) => readTask(id, await api(path(id)));
export const createTask = async (req: CreateTaskRequest) => {
  return readTask(
    req.spaceId,
    await postJson(
      at(req.spaceId, () => "tasks"),
      sent(req),
    ),
  );
};
/**
 * `was`: the schedule as it was read, which over a link is sent along, so what was changed there since isn't
 * overwritten (refused, as a file's save is).
 */
export const saveTask = async (id: string, req: CreateTaskRequest, was?: TaskView) => {
  const body = { ...sent(req), ...(was && linkedParts(id) && { was: sent(was) }) };
  return readTask(id, await putJson(path(id), body));
};
export const deleteTask = (id: string) => api(path(id), { method: "DELETE" });
export const runTask = (id: string) => postJson(path(id, "/run"), {});
/** Stops the command a task is running. */
export const stopTask = (id: string) => postJson(path(id, "/stop"), {});
/** Saves a command for the machine its space is on now. */
export const runTaskHere = (id: string) => postJson(path(id, "/here"), {});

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
    api(at(id, (own) => `activity/sessions/${taskLog(own)}?latest=true`))
      .then(async (r) => {
        setRuns(runsOf(ActivityPage.parse(await r.json()).events));
        setError(undefined);
      })
      // A task that never ran has no log yet.
      .catch((e) => (e instanceof ApiError && e.status === 404 ? setRuns([]) : setError(errorText(e))));
  }, [id, version]);
  return { runs, error };
}
