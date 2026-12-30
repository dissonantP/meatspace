import { type FlowSummary, linkMayRun, type TaskView } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { NewButton, Panel } from "../admin/Panel";
import { errorText, isUnreachable } from "../api";
import { useFlows } from "../flows/api";
import { FlowLink } from "../flows/FlowLink";
import { isMeatspaceHost, machineName, meatspaceHost } from "../meatspaceHost";
import { navigate } from "../route";
import type { Spaces } from "../spaces/spaces";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Icon, IconButton } from "../ui/Icon";
import { Menu, type MenuItem } from "../ui/Menu";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { type Column, Table } from "../ui/Table";
import { when } from "../ui/time";
import { FixedTaskDialog } from "./FixedTaskDialog";
import { HeartbeatDialog, isHeartbeat } from "./HeartbeatDialog";
import { ScheduleText } from "./ScheduleText";
import { TaskDialog } from "./TaskDialog";
import { RunMark } from "./TaskRuns";
import { deleteTask, runTask, saveTask, stopTask, useTasks } from "./tasks";
import "./tasks.css";

/**
 * What's open over the table: a schedule's dialog (on its last run, from Last run), New schedule's (on a
 * workflow, from its row) or New heartbeat's.
 */
export type OpenTask = { task: TaskView; lastRun?: boolean } | { workflow: FlowSummary } | "new" | "heartbeat";

/**
 * The schedules table: every schedule, or with `spaceId` that space's. A row opens its dialog (a
 * heartbeat's simple form, or the full one), Last run opens it on that run, Run now runs it and its ⋯
 * turns it off or on or deletes it; New heartbeat (in a space) and New schedule add one. The workflow a
 * schedule runs is a link to its editor. With `there`, the space is a linked Meatspace's, whose schedules are read and
 * run there: one that may not be from here (see linkMayRun) is only shown, turned off, stopped or deleted.
 */
export function TasksTable({
  spaces,
  spaceId,
  dialog,
  onCreated,
  onWorkflow = (id) => navigate({ view: "admin", section: "workflows", item: id }),
  there,
  unreachable,
}: {
  spaces: Spaces;
  /** The linked Meatspace's name, if the space is one of its. */
  there?: string;
  /** It can't be reached, which what's around the table says. */
  unreachable?: boolean;
  spaceId?: string;
  /** The open dialog, when what's around the table opens it too. */
  dialog?: [OpenTask | undefined, (open: OpenTask | undefined) => void];
  /** Told of a schedule New schedule made. */
  onCreated?: (task: TaskView) => void;
  /** Opens a workflow's editor where the space's table is; with no `spaceId`, Admin's is opened. */
  onWorkflow?: (id: string) => void;
}) {
  const { tasks, error, refresh } = useTasks(spaceId);
  const own = useState<OpenTask>();
  const [open, setOpen] = dialog ?? own;
  const [runError, setRunError] = useState<string>();
  /** Whether it failed only as a linked Meatspace couldn't be reached. */
  const unreached = useRef(false);
  // That's over once its schedules are read again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each read that gets there.
  useEffect(() => {
    if (!unreached.current) return;
    unreached.current = false;
    setRunError(undefined);
  }, [tasks]);
  const [removing, setRemoving] = useState<TaskView>();
  const ownFlows = useFlows();
  // This Meatspace's workflows say nothing of another's.
  const flows = there === undefined ? ownFlows.list : undefined;
  const shows = (id: string) => {
    const space = spaces.space(id);
    return !!space && !space.nameOnly;
  };
  const fixed = (t: TaskView) => there !== undefined && !linkMayRun(t, shows);

  /** Does something to a task from its row, saying if it fails. */
  const act = async (what: () => Promise<unknown>) => {
    setRunError(undefined);
    unreached.current = false;
    try {
      await what();
    } catch (e) {
      unreached.current = there !== undefined && isUnreachable(e);
      setRunError(errorText(e));
    }
    await refresh();
  };

  const turn = (t: TaskView): MenuItem => ({
    label: t.enabled ? "Turn off" : "Turn on",
    icon: t.enabled ? "stop" : "play",
    onSelect: () => void act(() => saveTask(t.id, { ...t, enabled: !t.enabled }, t)),
  });
  const menu = (t: TaskView): MenuItem[] => [
    ...(fixed(t) ? [] : [{ label: "Edit", icon: "pencil" as const, onSelect: () => setOpen({ task: t }) }]),
    ...(fixed(t) && !t.enabled ? [] : [turn(t)]),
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
    if (task && there !== undefined && fixed(task))
      return <FixedTaskDialog task={task} there={there} openRun={openRun} onClose={closeDialog} />;
    return open === "heartbeat" || (task && isHeartbeat(task)) ? (
      <HeartbeatDialog
        {...(task && { task })}
        spaceId={spaceId}
        openRun={openRun}
        linked={there !== undefined}
        onClose={closeDialog}
      />
    ) : (
      <TaskDialog
        spaces={spaces}
        task={task}
        newIn={spaceId}
        workflow={workflow}
        openRun={openRun}
        onCreated={onCreated}
        workflowLink={{ spaceId, onOpen: onWorkflow }}
        linked={there !== undefined}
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
    {
      key: "name",
      header: "Name",
      kind: "main",
      cell: (t) => (
        <TaskName
          task={t}
          flows={flows}
          space={spaces.space(t.spaceId)?.name}
          onLastRun={() => setOpen({ task: t, lastRun: true })}
          spaceId={spaceId}
          onWorkflow={onWorkflow}
          linked={there !== undefined}
        />
      ),
    },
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
  if (!tasks && unreachable) return null;
  if (!tasks) return error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <LoadingState />;
  const content = (
    <div className={spaceId ? "ms-tasks" : "ms-tasks ms-tasks-all"}>
      {spaceId && (
        <Row icons={<Icon name="plus" />} muted onOpen={() => setOpen("heartbeat")}>
          New heartbeat
        </Row>
      )}
      {spaceId && (
        <Row icons={<Icon name="plus" />} muted onOpen={() => setOpen("new")}>
          New schedule
        </Row>
      )}
      {!spaceId && tasks.length === 0 && <EmptyState label="No schedules yet" />}
      {tasks.length > 0 && (
        <Table
          columns={columns}
          rows={tasks}
          rowKey={(t) => t.id}
          rowLabel={(t) => `Edit ${t.name}`}
          onOpen={(task) => setOpen({ task })}
          action={(t) => (
            <span className="ms-task-actions">
              {t.running && t.action.kind === "process" ? (
                <IconButton name="stop" label="Stop" className="ghost" onClick={() => void act(() => stopTask(t.id))} />
              ) : (
                <IconButton
                  name="play"
                  label={t.running ? "Running" : "Run now"}
                  className="ghost"
                  disabled={t.running || !t.enabled || t.held || fixed(t) || workflowGone(t, flows)}
                  onClick={() => void act(() => runTask(t.id))}
                />
              )}
              <Menu label={`More for ${t.name}`} items={menu(t)} />
            </span>
          )}
        />
      )}
      {runError && <ErrorState message={runError} />}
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
  if (spaceId) return content;
  return (
    <Panel title="Your schedules" wide action={<NewButton label="New schedule" onClick={() => setOpen("new")} />}>
      {content}
    </Panel>
  );
}

const workflowGone = ({ action }: TaskView, flows?: FlowSummary[]) =>
  action.kind === "workflow" && !!flows && !flows.some((f) => f.id === action.workflow);

/**
 * Its name, and under it what would be cut off beside it: in a space, when it runs and ran; in a narrow table
 * of every space, its space and when it runs; the workflow it runs when named otherwise; and whether that, its
 * space (or Result to space) or the schedule is off or gone.
 */
function TaskName({
  task,
  flows,
  spaceId,
  space,
  onLastRun,
  onWorkflow,
  linked,
}: {
  task: TaskView;
  /** The space is a linked Meatspace's, whose machines and workflows aren't this one's. */
  linked?: boolean;
  flows?: FlowSummary[];
  /** The space whose table this is, if it's one's. */
  spaceId?: string;
  space?: string;
  onLastRun: () => void;
  onWorkflow: (id: string) => void;
}) {
  const inSpace = !!spaceId;
  const { action } = task;
  const flow = action.kind === "workflow" ? flows?.find((f) => f.id === action.workflow) : undefined;
  const notes = [
    // The narrowest tables have no columns for these two.
    (task.running || task.lastOutcome) && { text: <LastRun task={task} onOpen={onLastRun} />, only: "ms-task-mark" },
    task.showInWhatsNew && { text: <Icon name="bell" label="Shows in What's new" />, only: "ms-task-mark" },
    // Outside a space, these two have columns of their own when the table is wide.
    !inSpace && space && { text: space, only: "ms-task-narrow" },
    { text: <ScheduleText task={task} />, only: inSpace ? "" : "ms-task-narrow" },
    inSpace && task.enabled && !task.held && task.nextRun && { text: `next ${when(task.nextRun)}` },
    inSpace && task.lastRun && { text: `last ${when(task.lastRun)}` },
    // After when it runs: first, it took a line to itself on a phone.
    !task.enabled && { text: "off" },
    linked ? thereNote(task) : commandNote(task),
    flow && {
      text:
        flow.name === task.name ? (
          <FlowLink id={flow.id} spaceId={spaceId} onOpen={onWorkflow} label={`Go to workflow ${flow.name}`}>
            workflow
          </FlowLink>
        ) : (
          <>
            runs{" "}
            <FlowLink id={flow.id} spaceId={spaceId} onOpen={onWorkflow}>
              {flow.name}
            </FlowLink>
          </>
        ),
    },
    workflowGone(task, flows) && { text: "workflow deleted", bad: true },
    task.orphaned && { text: "space gone", bad: true },
  ].filter((note) => !!note);
  // Off, the whole name is muted.
  return (
    <span className={task.enabled ? "ms-task-name" : "ms-task-name ms-task-off"}>
      <span className="ms-task-title">{task.name}</span>
      {notes.length > 0 && (
        <span className="ms-task-notes">
          {notes.map(({ text, bad, only = "" }, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: plain text, with nothing of its own to keep.
            <span key={i} className={`${bad ? "ms-task-error" : "ms-task-note"} ${only}`}>
              {text}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

/** Where a command runs, if that's another machine than Meatspace's, or why it doesn't. */
function commandNote({ action, machine = meatspaceHost(), held }: TaskView) {
  if (action.kind !== "process") return undefined;
  if (held) return { text: `doesn't run: saved for ${machineName(machine)}`, bad: true, only: "" };
  return !isMeatspaceHost(machine) && { text: `on ${machine}`, only: "" };
}

/** What a linked Meatspace's schedule runs when that's not a prompt, and whether its command doesn't run there. */
function thereNote({ action, held }: TaskView) {
  if (action.kind === "workflow") return { text: `runs workflow ${action.workflow}`, only: "" };
  if (action.kind !== "process") return undefined;
  return held ? { text: "doesn't run: its space moved", bad: true, only: "" } : { text: "command", only: "" };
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
