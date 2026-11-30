import { Cron } from "croner";
import type { Every } from "./scheduler";

/** When a job on cron `schedule` (a valid one: see @meatspace/shared's CronSchedule) is next due. */
export function cronEvery(schedule: string): Every {
  const pattern = new Cron(schedule, { paused: true });
  return (last) => pattern.nextRun(new Date(last))?.getTime() ?? Number.POSITIVE_INFINITY;
}
