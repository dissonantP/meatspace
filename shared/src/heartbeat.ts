/**
 * A heartbeat is a prompt schedule that fires at a time of day on some weekdays. It has no stored
 * type: it's a schedule whose cron is `M H * * D`, so `heartbeatOf` recognises one from its cron.
 */
export type Heartbeat = {
  /** Weekdays it fires on, 0 (Sunday) to 6, ascending; all seven for daily. */
  days: number[];
  /** Time of day, "HH:MM" (24 hours, the server's time zone). */
  time: string;
};

export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];
const WEEKEND = [0, 6];
const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Display order of the weekdays: Monday first. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
export const dayName = (d: number) => NAMES[d] as string;

const same = (a: number[], b: number[]) => a.length === b.length && a.every((d, i) => d === b[i]);

/** The cron for a heartbeat: `M H * * D`, with `*` for every day. */
export function heartbeatCron({ days, time }: Heartbeat): string {
  const [h, m] = time.split(":").map(Number);
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  const dow = sorted.length === 7 ? "*" : sorted.join(",");
  return `${m} ${h} * * ${dow}`;
}

/** The heartbeat a cron expression is, if it is one (its weekdays as numbers, ranges or lists). */
export function heartbeatOf(cron: string): Heartbeat | undefined {
  const f = cron.trim().split(/\s+/);
  const [min, hour, dom, mon, dow] = f;
  if (f.length !== 5 || !/^\d{1,2}$/.test(min as string) || !/^\d{1,2}$/.test(hour as string)) return undefined;
  if (dom !== "*" || mon !== "*" || Number(min) > 59 || Number(hour) > 23) return undefined;
  const days = new Set<number>();
  for (const part of (dow as string) === "*" ? ["0-6"] : (dow as string).split(",")) {
    const m = /^(\d)(?:-(\d))?$/.exec(part);
    if (!m) return undefined;
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    if (from > 7 || to > 7 || to < from) return undefined;
    for (let d = from; d <= to; d++) days.add(d % 7);
  }
  return {
    days: [...days].sort((a, b) => a - b),
    time: `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`,
  };
}

/** "Every weekday at 9:00", "Every day at 18:30", "Every Monday at 9:00", "Every Mon, Wed at 9:00". */
export function describeHeartbeat({ days, time }: Heartbeat): string {
  const at = time.replace(/^0/, "");
  let when: string;
  if (days.length === 7) when = "day";
  else if (same(days, WEEKDAYS)) when = "weekday";
  else if (same(days, WEEKEND)) when = "weekend day";
  else if (days.length === 1) when = dayName(days[0] as number);
  else
    when = WEEK_ORDER.filter((d) => days.includes(d))
      .map((d) => dayName(d).slice(0, 3))
      .join(", ");
  return `Every ${when} at ${at}`;
}

const ordinal = (n: number) => {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${(!teen && ["st", "nd", "rd"][(n % 10) - 1]) || "th"}`;
};

/** "Monthly on the 1st at 10:00", where the cron is one day of every month at one time. */
export function describeMonthly(cron: string): string | undefined {
  const m = /^(\d{1,2}) (\d{1,2}) (\d{1,2}) \* \*$/.exec(cron.trim().replace(/\s+/g, " "));
  if (!m) return undefined;
  const [minute, hour, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (minute > 59 || hour > 23 || day < 1 || day > 31) return undefined;
  return `Monthly on the ${ordinal(day)} at ${hour}:${String(minute).padStart(2, "0")}`;
}
