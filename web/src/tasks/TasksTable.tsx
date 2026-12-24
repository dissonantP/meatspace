import { describeHeartbeat, type FlowSummary, heartbeatOf, type TaskView } from "@meatspace/shared";
import { useState } from "react";
import type { Spaces } from "../spaces/spaces";
import { Icon, IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { type Column, Table } from "../ui/Table";
import { when } from "../ui/time";
import { HeartbeatDialog, isHeartbeat } from "./HeartbeatDialog";
import { TaskDialog } from "./TaskDialog";
import { RunMark } from "./TaskRuns";
import { runTask, useTasks } from "./tasks";
import "./tasks.css";
import { errorText } from "../api";

/**
 * What's open over the table: a schedule's dialog (on its last run, from Last run), New schedule's (on a
 * workflow, from its row) or New heartbeat's.
 */
export type OpenTask = { task: TaskView; lastRun?: boolean } | { workflow: FlowSummary } | "new" | "heartbeat";

/**
 * The schedules table: every schedule, or with `spaceId` that space's. A row opens its dialog (a
 * heartbeat's simple form, or the full one), Last run opens it on that run, and Run now runs it;
 * New heartbeat (in a space) and New schedule add one.
 */
export function TasksTable({
  spaces,
  spaceId,
  dialog,
}: {
  spaces: Spaces;
  spaceId?: string;
  /** The open dialog, when what's around the table opens it too. */
  dialog?: [OpenTask | undefined, (open: OpenTask | undefined) => void];
}) {
  const { tasks, error, refresh } = useTasks(spaceId);
  const own = useState<OpenTask>();
  const [open, setOpen] = dialog ?? own;
  const [runError, setRunError] = useState<string>();

  const runNow = async (t: TaskView) => {
    setRunError(undefined);
    try {
      await runTask(t.id);
    } catch (e) {
      setRunError(errorText(e));
    }
    await refresh();
  };

  const closeDialog = () => {
    setOpen(undefined);
    void refresh();
  };
  const openDialog = () => {
    const task = openTask;
    const openRun = typeof open === "object" && "task" in open && open.lastRun;
    const workflow = typeof open === "object" && "workflow" in open ? open.workflow : undefined;
    return open === "heartbeat" || (task && isHeartbeat(task)) ? (
      <HeartbeatDialog {...(task && { task })} spaceId={spaceId} openRun={openRun} onClose={closeDialog} />
    ) : (
      <TaskDialog
        spaces={spaces}
        task={task}
        newIn={spaceId}
        workflow={workflow}
        openRun={openRun}
        onClose={closeDialog}
      />
    );
  };

  const columns: Column<TaskView>[] = [
    {
      key: "bell",
      kind: "slot",
      cell: (t) => t.showInWhatsNew && <Icon name="bell" label="Shows in What's new" />,
    },
    { key: "name", header: "Name", kind: "main", cell: (t) => <TaskName task={t} /> },
    // Within a space, every row's space is that one.
    ...(spaceId
      ? []
      : [
          {
            key: "space",
            header: "Space",
            kind: "secondary",
            cell: (t) => spaces.space(t.spaceId)?.name ?? "",
          } satisfies Column<TaskView>,
        ]),
    { key: "schedule", header: "Schedule", kind: "secondary", cell: (t) => <ScheduleText task={t} /> },
    {
      key: "last",
      header: "Last run",
      cell: (t) => <LastRun task={t} onOpen={() => setOpen({ task: t, lastRun: true })} />,
    },
  ];

  // As the table last read it, so its dialog's runs follow a run going; as it opened, once moved to another space.
  const openTask =
    typeof open === "object" && "task" in open ? (tasks?.find((t) => t.id === open.task.id) ?? open.task) : undefined;
  if (!tasks) return error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <LoadingState />;
  return (
    <div className="ms-tasks">
      {tasks.length > 0 && (
        <Table
          columns={columns}
          rows={tasks}
          rowKey={(t) => t.id}
          rowLabel={(t) => `Edit ${t.name}`}
          onOpen={(task) => setOpen({ task })}
          action={(t) => (
            <IconButton
              name="play"
              label={t.running ? "Running" : "Run now"}
              className="ghost"
              disabled={t.running || !t.enabled}
              onClick={() => void runNow(t)}
            />
          )}
        />
      )}
      {runError && <ErrorState message={runError} />}
      {spaceId && (
        <Row icons={<Icon name="plus" />} muted onOpen={() => setOpen("heartbeat")}>
          New heartbeat
        </Row>
      )}
      <Row icons={<Icon name="plus" />} muted onOpen={() => setOpen("new")}>
        New schedule
      </Row>
      {open && openDialog()}
    </div>
  );
}

/** Its name, with whether it's off and whether its space (or its Result to space) is gone. */
function TaskName({ task }: { task: TaskView }) {
  // Off, the whole name is muted, which shows even where the name is cut short.
  return (
    <span className={task.enabled ? undefined : "ms-task-off"}>
      {task.name}
      {!task.enabled && " · off"}
      {task.orphaned && <span className="ms-task-error"> · space gone</span>}
    </span>
  );
}

/** How the last run went and when (just how, on a narrow table), which opens that run; nothing before the first run. */
function LastRun({ task, onOpen }: { task: TaskView; onOpen: () => void }) {
  const outcome = task.running ? "running" : task.lastOutcome;
  if (!outcome || !task.lastRun) return null;
  const at = when(task.lastRun);
  return (
    <button
      type="button"
      className="ms-task-last"
      title={`${outcome} ${at}`}
      aria-label={`${outcome} ${at}`}
      onClick={(e) => {
        // The run, not the row's dialog on its fields.
        e.stopPropagation();
        onOpen();
      }}
    >
      <RunMark outcome={outcome} />
      <span className="ms-task-last-at">{at}</span>
    </button>
  );
}

/** A heartbeat's schedule in words ("Every weekday at 9:00"); any other as its cron. */
function ScheduleText({ task }: { task: TaskView }) {
  const beat = task.action.kind === "prompt" ? heartbeatOf(task.schedule) : undefined;
  return beat ? <span title={task.schedule}>{describeHeartbeat(beat)}</span> : <code>{task.schedule}</code>;
}
