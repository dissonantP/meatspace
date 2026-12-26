import { z } from "zod";

/** Whether an entry is being worked on now or comes later. There's no "done": finished work is taken off the list. */
export const TaskStatus = z.enum(["now", "next"]);
export type TaskStatus = z.infer<typeof TaskStatus>;

/** An entry's words. The bounds keep another machine's agent from filling the disk and other agents' context. */
export const TaskText = z.string().trim().min(1, "an entry needs some text").max(500);
export const MAX_TASK_ENTRIES = 50;

export const TaskEntry = z.object({
  id: z.string(),
  text: z.string(),
  status: TaskStatus,
  /** The user added it or wrote its words. */
  fromUser: z.boolean().optional(),
  /** The machine of the agent that wrote it, if not the one Meatspace runs on. */
  host: z.string().optional(),
});
export type TaskEntry = z.infer<typeof TaskEntry>;

/** A space's task list, which shows above its message box: what its agent works on and what's next, in order. */
export const TaskList = z.object({
  entries: z.array(TaskEntry),
  /** When it last changed; unset for a list never written. */
  updatedAt: z.string().optional(),
});
export type TaskList = z.infer<typeof TaskList>;

/** The list as an agent sets it, whole. */
export const SetTaskList = z.object({
  entries: z.array(z.object({ text: TaskText, status: TaskStatus })).max(MAX_TASK_ENTRIES),
});
export type SetTaskList = z.infer<typeof SetTaskList>;

/** An entry the user adds; it goes last, as next. */
export const AddTaskEntry = z.strictObject({ text: TaskText });
export type AddTaskEntry = z.infer<typeof AddTaskEntry>;

/** The user's change to one entry. */
export const ChangeTaskEntry = z.strictObject({ text: TaskText.optional(), status: TaskStatus.optional() });
export type ChangeTaskEntry = z.infer<typeof ChangeTaskEntry>;
