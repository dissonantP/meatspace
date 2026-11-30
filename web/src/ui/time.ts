/** The clock time alone, e.g. 7:20 AM. */
export const clock = (d: Date) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** A time as the clock time, with the date when it isn't today. */
export function when(iso: string): string {
  const d = new Date(iso);
  const time = clock(d);
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

/** A date without the time, with the year when it isn't this year, and the weekday if asked. */
export function day(iso: string, { weekday = false } = {}): string {
  const d = new Date(iso);
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString([], {
    ...(weekday ? { weekday: "short" } : {}),
    month: "short",
    day: "numeric",
    ...(thisYear ? {} : { year: "numeric" }),
  });
}
