import type { TaskView } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { ConfirmDelete, DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { ScheduleText } from "./ScheduleText";
import { TaskRuns } from "./TaskRuns";
import { deleteTask, saveTask } from "./tasks";

/** What it runs, under its kind's name, and why it's only changed and run where it is. */
function shown({ action }: TaskView, there: string) {
  const only = `can only be changed and run on ${there}.`;
  if (action.kind === "process") return { label: "Command", runs: action.command, why: `A command schedule ${only}` };
  if (action.kind === "workflow")
    return { label: "Workflow", runs: action.workflow, why: `A workflow schedule ${only}` };
  const why = `This schedule sends its result to a space this link doesn't show, so it ${only}`;
  return { label: "Prompt", runs: action.text, why };
}

/** A linked Meatspace's schedule that isn't changed or run from here: what it runs, when, and its runs. */
export function FixedTaskDialog({
  task,
  there,
  openRun,
  onClose,
}: {
  task: TaskView;
  there: string;
  openRun?: boolean | undefined;
  onClose: () => void;
}) {
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string>();
  if (removing)
    return (
      <ConfirmDelete
        name={task.name}
        onDelete={async () => {
          await deleteTask(task.id);
          onClose();
        }}
        onClose={() => setRemoving(false)}
      />
    );
  const turnOff = () => {
    setError(undefined);
    saveTask(task.id, { ...task, enabled: false }, task).catch((e) => setError(errorText(e)));
  };
  const { label, runs, why } = shown(task, there);
  return (
    <Dialog wide title={task.name} onClose={onClose} footer={<DeleteButton onClick={() => setRemoving(true)} />}>
      <p className="ms-dialog-text">{why}</p>
      <section className="ms-task-runs">
        <h3>{label}</h3>
        <pre className={task.action.kind === "prompt" ? "ms-task-reply ms-task-prompt" : "ms-task-output"}>{runs}</pre>
        <h3>Schedule</h3>
        <ScheduleText task={task} />
      </section>
      {task.enabled ? <Switch label="Enabled" checked onChange={turnOff} /> : <p className="ms-dialog-text">Off</p>}
      {error && <ErrorState message={error} />}
      <TaskRuns
        id={task.id}
        version={`${task.lastRun}${task.running}`}
        command={task.action.kind === "process"}
        openNewest={openRun}
      />
    </Dialog>
  );
}
