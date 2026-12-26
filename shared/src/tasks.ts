import { z } from "zod";
import { FlowId } from "./flows";
import { CronSchedule } from "./schedule";
import { AbsolutePath, SpaceId } from "./spaces";

/**
 * What a task does when it runs: send a prompt to its space's agent, through its queue (a run
 * lasts until the turn it's delivered in ends), or run a shell command (`sh -c`) in `cwd`, a
 * folder under the allowed roots, or else in its space's folder (a run lasts until it exits), or
 * send the space's agent a workflow's instructions, read at each run (lasting as a prompt's does).
 */
export const TaskAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("prompt"), text: z.string().min(1) }),
  z.object({
    kind: z.literal("process"),
    command: z.string().min(1),
    cwd: AbsolutePath.optional(),
  }),
  z.object({ kind: z.literal("workflow"), workflow: FlowId }),
]);
export type TaskAction = z.infer<typeof TaskAction>;

export const CreateTaskRequest = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((s) => !/[\r\n]/.test(s), "the name must be one line"),
  /** The space it belongs to: whose agent a prompt goes to, and where a command runs by default. */
  spaceId: SpaceId,
  schedule: CronSchedule,
  action: TaskAction,
  /**
   * Result to: the space whose queue gets each run's result, if any (the agent message a prompt's
   * turn ended with, or a process's output and exit code).
   */
  output: z.object({ spaceId: SpaceId }).optional(),
  enabled: z.boolean().default(true),
  /**
   * Whether the turns it starts give their space new updates in What's new: its prompt's, and the
   * one its result starts in the Result to space.
   */
  showInWhatsNew: z.boolean().default(true),
});
export type CreateTaskRequest = z.input<typeof CreateTaskRequest>;

/** A stored task. Replacing one (PUT) takes the same fields as creating it. */
export const Task = CreateTaskRequest.extend({
  id: z.string(),
  createdAt: z.iso.datetime(),
  /** The user's messages it was made for, if an agent made it (see InboxEntry's `asks`); set by the server. */
  asks: z.array(z.string()).optional(),
});
export type Task = z.infer<typeof Task>;

/**
 * A task as listed: with when it last ran (and how that ended) and is next due (ISO times),
 * whether a run is going, and whether its space or its Result to space is gone (`orphaned`; it
 * then fails when it runs, and stays listed until removed).
 */
export const TaskView = Task.extend({
  lastRun: z.iso.datetime().optional(),
  /** How the last run that wasn't skipped ended. */
  lastOutcome: z.enum(["ok", "failed"]).optional(),
  nextRun: z.iso.datetime().optional(),
  running: z.boolean(),
  orphaned: z.boolean(),
});
export type TaskView = z.infer<typeof TaskView>;
export const TaskViewList = z.array(TaskView);

/** A task's own activity log (its session id there), which holds its runs. */
export const taskLog = (id: string) => `task-${id}`;
