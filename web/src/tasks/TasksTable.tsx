import { describeHeartbeat, type FlowSummary, heartbeatOf, type TaskView } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { useFlows } from "../flows/api";
import type { Spaces } from "../spaces/spaces";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Icon, IconButton } from "../ui/Icon";
import { Menu, type MenuItem } from "../ui/Menu";
import { Row } from "../ui/Row";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { type Column, Table } from "../ui/Table";
import { when } from "../ui/time";
import { HeartbeatDialog, isHeartbeat } from "./HeartbeatDialog";
import { TaskDialog } from "./TaskDialog";
import { RunMark } from "./TaskRuns";
import { deleteTask, runTask, saveTask, useTasks } from "./tasks";
import "./tasks.css";

/**
 * What's open over the table: a schedule's dialog (on its last run, from Last run), New schedule's (on a
 * workflow, from its row) or New heartbeat's.
 */
export type OpenTask = { task: TaskView; lastRun?: boolean } | { workflow: FlowSummary } | "new" | "heartbeat";

/**
 * The schedules table: every schedule, or with `spaceId` that space's. A row opens its dialog (a
 * heartbeat's simple form, or the full one), Last run opens it on that run, Run now runs it and its ⋯
 * turns it off or on or deletes it; New heartbeat (in a space) and New schedule add one.
 */
export function TasksTable({
  spaces,
  spaceId,
  dialog,
  onCreated,
}: {
  spaces: Spaces;
  spaceId?: string;
  /** The open dialog, when what's around the table opens it too. */
  dialog?: [OpenTask | undefined, (open: OpenTask | undefined) => void];
  /** Told of a schedule New schedule made. */
  onCreated?: (task: TaskView) => void;
}) {
  const { tasks, error, refresh } = useTasks(spaceId);
  const own = useState<OpenTask>();
  const [open, setOpen] = dialog ?? own;
  const [runError, setRunError] = useState<string>();
  const [removing, setRemoving] = useState<TaskView>();
  const { list: flows } = useFlows();

  /** Does something to a task from its row, saying if it fails. */
  const act = async (what: () => Promise<unknown>) => {
    setRunError(undefined);
    try {
      await what();
    } catch (e) {
      setRunError(errorText(e));
    }
    await refresh();
  };

  const menu = (t: TaskView): MenuItem[] => [
    { label: "Edit", icon: "pencil", onSelect: () => setOpen({ task: t }) },
    {
      label: t.enabled ? "Turn off" : "Turn on",
      icon: t.enabled ? "stop" : "play",
      onSelect: () => void act(() => saveTask(t.id, { ...t, enabled: !t.enabled })),
    },
    { label: "Delete", icon: "trash", danger: true, onSelect: () => setRemoving(t) },
  ];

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
        onCreated={onCreated}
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
    { key: "name", header: "Name", kind: "main", cell: (t) => <TaskName task={t} flows={flows} inSpace={!!spaceId} /> },
    // Within a space, every row's space is that one, and when it runs is under its name, where a narrow
    // table keeps it.
    ...(spaceId
      ? []
      : ([
          {
            key: "space",
            header: "Space",
            kind: "secondary",
            cell: (t) => spaces.space(t.spaceId)?.name ?? "",
          },
          { key: "schedule", header: "Schedule", kind: "secondary", cell: (t) => <ScheduleText task={t} /> },
        ] satisfies Column<TaskView>[])),
    {
      key: "last",
      header: <span className="ms-task-last-head">Last run</span>,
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
            <span className="ms-task-actions">
              <IconButton
                name="play"
                label={t.running ? "Running" : "Run now"}
                className="ghost"
                disabled={t.running || !t.enabled || workflowGone(t, flows)}
                onClick={() => void act(() => runTask(t.id))}
              />
              <Menu label={`More for ${t.name}`} items={menu(t)} />
            </span>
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
      {removing && (
        <ConfirmDelete
          name={removing.name}
          onDelete={async () => {
            await deleteTask(removing.id);
            setRemoving(undefined);
            await refresh();
          }}
          onClose={() => setRemoving(undefined)}
        />
      )}
    </div>
  );
}

const workflowGone = ({ action }: TaskView, flows?: FlowSummary[]) =>
  action.kind === "workflow" && !!flows && !flows.some((f) => f.id === action.workflow);

/**
 * Its name, and under it what would be cut off beside it: in a space, when it runs and ran; the workflow
 * it runs when named otherwise; and whether that, its space (or Result to space) or the schedule is off or
 * gone.
 */
function TaskName({ task, flows, inSpace }: { task: TaskView; flows?: FlowSummary[]; inSpace: boolean }) {
  const { action } = task;
  const flow = action.kind === "workflow" ? flows?.find((f) => f.id === action.workflow) : undefined;
  const notes = [
    !task.enabled && { text: "off" },
    inSpace && { text: <ScheduleText task={task} inWords /> },
    inSpace && task.enabled && task.nextRun && { text: `next ${when(task.nextRun)}` },
    inSpace && task.lastRun && { text: `last ${when(task.lastRun)}` },
    flow && { text: flow.name === task.name ? "workflow" : `runs ${flow.name}` },
    workflowGone(task, flows) && { text: "workflow deleted", bad: true },
    task.orphaned && { text: "space gone", bad: true },
  ].filter((note) => !!note);
  // Off, the whole name is muted.
  return (
    <span className={task.enabled ? "ms-task-name" : "ms-task-name ms-task-off"}>
      <span className="ms-task-title">{task.name}</span>
      {notes.length > 0 && (
        <span className="ms-task-notes">
          {notes.map(({ text, bad }, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: plain text, with nothing of its own to keep.
            <span key={i} className={bad ? "ms-task-error" : "ms-task-note"}>
              {text}
            </span>
          ))}
        </span>
      )}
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

/** A heartbeat's schedule in words ("Every weekday at 9:00"), and with `inWords` any like it; any other as its cron. */
function ScheduleText({ task, inWords }: { task: TaskView; inWords?: boolean }) {
  const beat = inWords || task.action.kind === "prompt" ? heartbeatOf(task.schedule) : undefined;
  return beat ? <span title={task.schedule}>{describeHeartbeat(beat)}</span> : <code>{task.schedule}</code>;
}
