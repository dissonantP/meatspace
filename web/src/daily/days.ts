import { addDays, type Day, dateOf, dayOfDate, type Todo } from "@meatspace/shared";

const name = (day: Day, part: "weekday" | "month") => dateOf(day).toLocaleDateString("en", { [part]: "long" });

/** A day in words: Saturday 26 December. */
export const dayName = (day: Day) => `${name(day, "weekday")} ${dateOf(day).getDate()} ${name(day, "month")}`;

/** The month a day is in: December 2026. */
export const monthName = (day: Day) => `${name(day, "month")} ${dateOf(day).getFullYear()}`;

/** The first day of the month `n` months after the one `day` is in. */
export const monthStart = (day: Day, n = 0): Day => {
  const d = dateOf(day);
  return dayOfDate(new Date(d.getFullYear(), d.getMonth() + n, 1));
};

/** The days of a month, and how many days of its first week, from Monday, come before it. */
export function monthDays(first: Day): { days: Day[]; before: number } {
  const end = monthStart(first, 1);
  const days: Day[] = [];
  for (let d = first; d < end; d = addDays(d, 1)) days.push(d);
  return { days, before: (dateOf(first).getDay() + 6) % 7 };
}

/**
 * The todos a day shows: a past day those finished on it; today those too, and every open one that was for today or
 * before; a later day those planned for it, with any finished ahead of it.
 */
export const todosOn = (todos: Todo[], day: Day, today: Day): Todo[] =>
  todos.filter((t) => {
    if (day > today) return t.day === day;
    return t.done ? t.done === day : day === today && t.day <= today;
  });

/** How long a todo has been waiting: since yesterday, since Wednesday, or, a week ago or more, since 12 December. */
export function waiting({ day }: Todo, today: Day): string | undefined {
  if (day >= today) return undefined;
  if (day === addDays(today, -1)) return "since yesterday";
  if (day > addDays(today, -7)) return `since ${name(day, "weekday")}`;
  return `since ${dateOf(day).getDate()} ${name(day, "month")}`;
}
