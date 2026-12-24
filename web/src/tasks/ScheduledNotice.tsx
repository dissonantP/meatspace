import type { TaskView } from "@meatspace/shared";
import { IconButton } from "../ui/Icon";
import { when } from "../ui/time";
import { useTasks } from "./tasks";

/** Says a schedule was made and when it next runs, for as long as there is that schedule. */
export function ScheduledNotice({ task, onDismiss }: { task: TaskView; onDismiss: () => void }) {
  const { tasks } = useTasks(task.spaceId);
  const now = tasks ? tasks.find((t) => t.id === task.id) : task;
  if (!now) return null;
  return (
    <div className="ms-scheduled" role="status">
      <span>
        Scheduled “{now.name}”{now.nextRun ? `: next run ${when(now.nextRun)}` : ", turned off"}.
      </span>
      <IconButton name="x" label="Dismiss" className="ghost" onClick={onDismiss} />
    </div>
  );
}
