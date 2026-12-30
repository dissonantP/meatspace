import { describeHeartbeat, describeMonthly, heartbeatOf, type TaskView } from "@meatspace/shared";
import { when } from "../ui/time";

/** When it runs: in words where there are some for it, else its cron; the tooltip has it as stored. */
export function ScheduleText({ task: { schedule } }: { task: TaskView }) {
  const beat = heartbeatOf(schedule);
  const words = beat ? describeHeartbeat(beat) : describeMonthly(schedule);
  if (words) return <span title={schedule}>{words}</span>;
  if (/^\d{4}-\d\d-\d\d[T ]/.test(schedule)) return <span title={schedule}>Once, {when(schedule)}</span>;
  return <code title={schedule}>{schedule}</code>;
}
