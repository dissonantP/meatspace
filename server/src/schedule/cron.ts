import { Cron } from "croner";
import type { Every } from "./scheduler";

/** When a job on cron `schedule` (a valid one: see @meatspace/shared's CronSchedule) is next due. */
export function cronEvery(schedule: string): Every {
  const pattern = new Cron(schedule, { paused: true });
  return (last) => pattern.nextRun(new Date(last))?.getTime() ?? Number.POSITIVE_INFINITY;
}

/** Whether cron `schedule` is due just once more: it names a date rather than repeating. */
export const isOneTime = (schedule: string) => new Cron(schedule, { paused: true }).nextRuns(2).length === 1;
