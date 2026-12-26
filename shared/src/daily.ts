import { z } from "zod";

/** A calendar day, as YYYY-MM-DD: the user's, which ends when their setting says. */
export const Day = z.iso.date();
export type Day = z.infer<typeof Day>;

const TodoText = z.string().trim().min(1, "a todo needs a text");

/** A todo of the user's. Until it's done it carries over from day to day. */
export const Todo = z.object({
  id: z.string(),
  text: TodoText,
  /** The day it was added on, or planned for. */
  day: Day,
  /** The day it was checked off on, where it stays. */
  done: Day.optional(),
});
export type Todo = z.infer<typeof Todo>;

/** The Daily goals page: what day it is, every todo, and the past days with something on them. */
export const DailyGoals = z.object({ today: Day, todos: z.array(Todo), days: z.array(Day) });
export type DailyGoals = z.infer<typeof DailyGoals>;

/** What a past day's record says the user did, and what their agents did; one that isn't there isn't written yet. */
export const DayEntry = z.object({ you: z.string().optional(), agents: z.string().optional() });
export type DayEntry = z.infer<typeof DayEntry>;

export const AddTodoRequest = z.object({ text: TodoText, day: Day });
export const ChangeTodoRequest = z.object({ text: TodoText.optional(), done: z.boolean().optional() });
export type ChangeTodoRequest = z.infer<typeof ChangeTodoRequest>;

/** The hour a day ends at, by the server's clock: 0 is midnight, and one before noon is in the night after it. */
export const DayEnd = z.object({ hour: z.number().int().min(0).max(23) });
export type DayEnd = z.infer<typeof DayEnd>;

/** The day as a local Date, at midnight. */
export const dateOf = (day: Day) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
};
const p = (n: number) => String(n).padStart(2, "0");
/** The calendar date of a local Date. */
export const dayOfDate = (d: Date): Day => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;

/** The day `n` days after `day`. */
export const addDays = (day: Day, n: number): Day => {
  const d = dateOf(day);
  return dayOfDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
};
