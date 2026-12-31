import { describeHeartbeat, describeMonthly, heartbeatOf, type TaskView } from "@meatspace/shared";
import { when } from "../ui/time";

/** A schedule in words, where there are some for it. */
export function scheduleWords(schedule: string) {
  const beat = heartbeatOf(schedule);
  if (beat) return describeHeartbeat(beat);
  const monthly = describeMonthly(schedule);
  if (monthly) return monthly;
  return /^\d{4}-\d\d-\d\d[T ]/.test(schedule) ? `Once, ${when(schedule)}` : undefined;
}

/** When it runs: in words where there are some for it, else its cron; the tooltip has it as stored. */
export function ScheduleText({ task: { schedule } }: { task: TaskView }) {
  const words = scheduleWords(schedule);
  if (words) return <span title={schedule}>{words}</span>;
  return <code title={schedule}>{schedule}</code>;
}
