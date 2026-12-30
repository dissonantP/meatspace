import { isDeepStrictEqual } from "node:util";
import {
  CreateTaskRequest,
  linkMayRun,
  SCHEDULE_GUARDS,
  type ScheduleGuard,
  type Task,
  TaskView,
  taskLog,
} from "@meatspace/shared";
import { clean } from "./clean";
import { LinkedError } from "./links";

/**
 * What of this Meatspace's schedules the user at the other end of a link sees and changes: those of the spaces the link
 * shows, but what another link's user wrote. They write and run prompts only (see linkMayRun): a command runs with
 * nothing asked, past the link's loosest mode, and a workflow is this installation's, not a space's.
 */
export type LinkSchedules = {
  link: string;
  shows: (space: string) => boolean;
  /** Whether there's still a link by that id. */
  there: (link: string) => boolean;
  /** This Meatspace's answer for a schedule. */
  get: (id: string) => Response | Promise<Response>;
};

export const isScheduleGuard = (guard: string | undefined): guard is ScheduleGuard =>
  (SCHEDULE_GUARDS as readonly (string | undefined)[]).includes(guard);

const anothers = ({ link, there }: LinkSchedules, task: Task) =>
  task.link !== undefined && task.link !== link && there(task.link);

export const shownSchedules = (all: TaskView[], of: LinkSchedules) =>
  all.filter((task) => of.shows(task.spaceId) && !anothers(of, task));

/** A schedule as the other end is told it: without which link or machine wrote it, or what it was made for. */
export const told = ({ link, fromHost, request, machine, ...task }: TaskView) => task;

async function scheduleThere(of: LinkSchedules, id: string): Promise<TaskView> {
  const answer = await of.get(id);
  if (!answer.ok) throw new LinkedError("there's no such schedule there any more", 404);
  const task = TaskView.parse(await answer.json());
  if (anothers(of, task)) throw new LinkedError("there's no such schedule there any more", 404);
  if (!of.shows(task.spaceId)) throw new LinkedError("that space isn't open to you", 403);
  return task;
}

const notRun = () =>
  new LinkedError(
    "over a link only prompt schedules with a result in a space it shows can be made, changed or run",
    403,
  );

/** The fields a body asks for, which may only be of spaces the link shows. */
function asked(of: LinkSchedules, body: unknown) {
  const read = CreateTaskRequest.safeParse(body);
  if (!read.success) throw new LinkedError(read.error.issues[0]?.message ?? "that call can't be read", 400);
  if (!of.shows(read.data.spaceId)) throw new LinkedError("that space isn't open to you", 403);
  return read.data;
}

/** A schedule's fields, as they compare. */
const fields = (task: unknown) => JSON.parse(JSON.stringify(CreateTaskRequest.parse(task)));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `next` with what the other side was only shown cleaned, and sent back so, as it is here: saving it for something
 * else, like turning it off, mustn't rewrite it.
 */
function unchanged(next: unknown, now: unknown): unknown {
  if (isDeepStrictEqual(next, clean(now))) return now;
  if (!isRecord(next) || !isRecord(now)) return next;
  return Object.fromEntries(Object.entries(next).map(([key, value]) => [key, unchanged(value, now[key])]));
}

/** Whether it's no longer as the body says it was read (`was`), if it says. */
function changedSince(body: unknown, now: TaskView) {
  const { was } = (body ?? {}) as { was?: unknown };
  if (was === undefined) return false;
  const read = CreateTaskRequest.safeParse(was);
  return !read.success || !isDeepStrictEqual(unchanged(fields(read.data), fields(now)), fields(now));
}

const turnsOff = (next: unknown, now: TaskView) => isDeepStrictEqual(fields(next), { ...fields(now), enabled: false });

/** Throws unless the link's user may do this; answers with the body to pass on, if it isn't the one they sent. */
export async function guardSchedule(
  guard: ScheduleGuard,
  of: LinkSchedules,
  { task: named = "", log = "" }: Record<string, string>,
  body: unknown,
): Promise<unknown> {
  // Filtered in the answer.
  if (guard === "schedules") return;
  if (guard === "new-schedule") {
    if (!linkMayRun(asked(of, body), of.shows)) throw notRun();
    return;
  }
  if (guard === "schedule-log") {
    const prefix = taskLog("");
    const id = decodeURIComponent(log);
    if (!id.startsWith(prefix)) throw new LinkedError("that can't be read over a link", 403);
    await scheduleThere(of, id.slice(prefix.length));
    return;
  }
  const now = await scheduleThere(of, decodeURIComponent(named));
  if (guard === "change-schedule" && changedSince(body, now))
    throw new LinkedError("it was changed there meanwhile", 412);
  if (guard === "run-schedule" && !linkMayRun(now, of.shows)) throw notRun();
  if (guard === "change-schedule") {
    const next = asked(of, unchanged(fields(asked(of, body)), fields(now)));
    if (!turnsOff(next, now) && !(linkMayRun(now, of.shows) && linkMayRun(next, of.shows))) throw notRun();
    return next;
  }
}
