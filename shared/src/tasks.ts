import { z } from "zod";
import { FlowId } from "./flows";
import { CronSchedule } from "./schedule";
import { AbsolutePath, SpaceId } from "./spaces";

/** The longest a command's timeout can be. */
export const MOST_TIMEOUT_MINUTES = 30_000;

/**
 * What a task does when it runs: send a prompt to its space's agent, through its queue (a run
 * lasts until the turn it's delivered in ends), or run a shell command (`sh -c`) in `cwd`, a
 * folder under the allowed roots, or else in its space's folder, on the machine it was saved for (see Task.machine;
 * a run lasts until it exits), or
 * send the space's agent a workflow's instructions, read at each run (lasting as a prompt's does).
 */
export const TaskAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("prompt"), text: z.string().min(1) }),
  z.object({
    kind: z.literal("process"),
    command: z.string().min(1),
    cwd: AbsolutePath.optional(),
    /** The command is stopped if it's still running after this long; never without it. */
    timeoutMinutes: z.number().int().positive().max(MOST_TIMEOUT_MINUTES).optional(),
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
   * Send the result to: the space whose queue gets each run's result, if any (the agent message a prompt's
   * turn ended with, or a process's output and exit code).
   */
  output: z.object({ spaceId: SpaceId }).optional(),
  enabled: z.boolean().default(true),
  /**
   * Whether the turns it starts give their space new updates in What's new: its prompt's, and the
   * one its result starts in the result space.
   */
  showInWhatsNew: z.boolean().default(true),
});
export type CreateTaskRequest = z.input<typeof CreateTaskRequest>;

/** A stored task. Replacing one (PUT) takes the same fields as creating it. */
export const Task = CreateTaskRequest.extend({
  id: z.string(),
  createdAt: z.iso.datetime(),
  /** The request on the tracker it was made for, if an agent made it; set by the server. */
  request: z.string().optional(),
  /**
   * The machine a command was saved for, the only one it runs on; set by the server. None: it was saved before there
   * was this, and is Meatspace's machine's.
   */
  machine: z.string().optional(),
  /**
   * The other machine whose agent without full access wrote its name or what it does; set by the server. What it sends
   * is marked as that machine's.
   */
  fromHost: z.string().optional(),
  /** The link whose user wrote its name or what it does, operating this Meatspace; set by the server. */
  link: z.string().optional(),
});
export type Task = z.infer<typeof Task>;

/**
 * A task as listed: with when it last ran (and how that ended) and is next due (ISO times),
 * whether a run is going, and whether its space or its result space is gone (`orphaned`; it
 * then fails when it runs, and stays listed until removed).
 */
export const TaskView = Task.extend({
  lastRun: z.iso.datetime().optional(),
  /** How the last run that wasn't skipped ended. */
  lastOutcome: z.enum(["ok", "failed"]).optional(),
  nextRun: z.iso.datetime().optional(),
  running: z.boolean(),
  /** A command that doesn't run, as its space is on another machine than the one it was saved for. */
  held: z.boolean(),
  orphaned: z.boolean(),
});
export type TaskView = z.infer<typeof TaskView>;
export const TaskViewList = z.array(TaskView);

/**
 * Whether the user of a linked Meatspace that operates this one may write and run it: a prompt, whose result goes
 * nowhere the link doesn't show. A command or a workflow is only theirs to see, turn off, stop or delete.
 */
export const linkMayRun = ({ action, output }: Pick<Task, "action" | "output">, shows: (space: string) => boolean) =>
  action.kind === "prompt" && (!output || shows(output.spaceId));

/** A task's own activity log (its session id there), which holds its runs. */
export const taskLog = (id: string) => `task-${id}`;
