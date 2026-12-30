import { describeHeartbeat, heartbeatOf, type TaskView } from "@meatspace/shared";
import { when } from "../ui/time";

/** When it runs: in words for a heartbeat's kind of schedule or a single time, else its cron; the tooltip has it as stored. */
export function ScheduleText({ task: { schedule } }: { task: TaskView }) {
  const beat = heartbeatOf(schedule);
  if (beat) return <span title={schedule}>{describeHeartbeat(beat)}</span>;
  if (/^\d{4}-\d\d-\d\d[T ]/.test(schedule)) return <span title={schedule}>Once, {when(schedule)}</span>;
  return <code title={schedule}>{schedule}</code>;
}
