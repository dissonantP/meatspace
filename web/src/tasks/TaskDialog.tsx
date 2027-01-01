import {
  type CreateTaskRequest,
  CronSchedule,
  type FlowSummary,
  HOME_SPACE_ID,
  MOST_TIMEOUT_MINUTES,
  type TaskView,
} from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { errorText } from "../api";
import { useFlows } from "../flows/api";
import { FlowLink } from "../flows/FlowLink";
import { HostFolderBrowser } from "../folders/FolderBrowser";
import { FolderField } from "../folders/FolderField";
import { hostOf, isMeatspaceHost, machineName, meatspaceHost } from "../meatspaceHost";
import { keepingNav, navigate } from "../route";
import { type Spaces, spaceOptions } from "../spaces/spaces";
import { useAutosavedFile } from "../ui/autosave";
import { ConfirmDelete, DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { RadioOptions, Select, Switch, TextArea, TextField } from "../ui/Field";
import { InfoCard } from "../ui/InfoCard";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { UnsavedDialog } from "../ui/UnsavedChanges";
import { scheduleWords } from "./ScheduleText";
import { TaskRuns } from "./TaskRuns";
import { createTask, deleteTask, getTask, runTaskHere, saveTask } from "./tasks";

type Does = "prompt" | "process" | "workflow";
const DOES = [
  { value: "prompt", label: "Prompt" },
  { value: "process", label: "Command" },
  { value: "workflow", label: "Workflow" },
] satisfies { value: Does; label: string }[];

/** A task as its dialog edits it: the prompt and the command each kept while the other is picked. */
type Draft = {
  name: string;
  spaceId: string;
  schedule: string;
  does: Does;
  prompt: string;
  command: string;
  /** The workflow's id, or "" for none picked. */
  workflow: string;
  /** The command's folder, if it's not the space's. */
  cwd?: string;
  /** After how many minutes the command is stopped, as typed; "" for never. */
  minutes: string;
  /** The "Send the result to" space's id, or "" for none. */
  output: string;
  enabled: boolean;
  showInWhatsNew: boolean;
};

const NO_OUTPUT = "";
/** What a new task's schedule starts as: daily at 09:00. */
const FIRST_SCHEDULE = "0 9 * * *";

const newDraft = (spaceId: string): Draft => ({
  name: "",
  spaceId,
  schedule: FIRST_SCHEDULE,
  does: "prompt",
  prompt: "",
  command: "",
  minutes: "",
  workflow: "",
  output: NO_OUTPUT,
  enabled: true,
  showInWhatsNew: true,
});

function toDraft(t: TaskView): Draft {
  const { action } = t;
  return {
    ...newDraft(t.spaceId),
    name: t.name,
    schedule: t.schedule,
    does: action.kind,
    ...(action.kind === "prompt" && { prompt: action.text }),
    ...(action.kind === "process" && {
      command: action.command,
      ...(action.cwd && { cwd: action.cwd }),
      minutes: action.timeoutMinutes?.toString() ?? "",
    }),
    ...(action.kind === "workflow" && { workflow: action.workflow }),
    output: t.output?.spaceId ?? NO_OUTPUT,
    enabled: t.enabled,
    showInWhatsNew: t.showInWhatsNew,
  };
}

/** Whether "Stop after" is left empty, or a number of minutes a command can have. */
const validMinutes = (typed: string) =>
  !typed || (Number.isInteger(Number(typed)) && Number(typed) > 0 && Number(typed) <= MOST_TIMEOUT_MINUTES);

/** The task the draft makes, if it's a valid one. */
function toRequest(d: Draft): CreateTaskRequest | undefined {
  if (!d.name.trim() || !CronSchedule.safeParse(d.schedule).success) return undefined;
  const text = { prompt: d.prompt, process: d.command, workflow: d.workflow }[d.does].trim();
  if (!text || (d.does === "process" && !validMinutes(d.minutes))) return undefined;
  const minutes = d.does === "process" ? Number(d.minutes) : 0;
  const action: CreateTaskRequest["action"] =
    d.does === "prompt"
      ? { kind: "prompt", text }
      : d.does === "workflow"
        ? { kind: "workflow", workflow: text }
        : { kind: "process", command: text, ...(d.cwd && { cwd: d.cwd }), ...(minutes && { timeoutMinutes: minutes }) };
  return {
    name: d.name.trim(),
    spaceId: d.spaceId,
    schedule: d.schedule.trim(),
    action,
    ...(d.output !== NO_OUTPUT && { output: { spaceId: d.output } }),
    enabled: d.enabled,
    showInWhatsNew: d.showInWhatsNew,
  };
}

/** The command field's label, which says where it runs if that's not Meatspace's machine. */
const commandLabel = (machine: string) => (isMeatspaceHost(machine) ? "Command" : `Command, run on ${machine}`);

type Props = {
  spaces: Spaces;
  /** The schedule to show, or none for New schedule. */
  task?: TaskView;
  /** The space a new task starts in; Home when none is given. */
  newIn?: string;
  /** The workflow a new schedule starts on, from its row's Schedule. */
  workflow?: FlowSummary;
  /** Opens on the newest run (Last run in the table). */
  openRun?: boolean;
  /** Told of the schedule New schedule made, before it closes. */
  onCreated?: (task: TaskView) => void;
  /** Where a saved schedule's link to its workflow goes; its space's Workflows tab when none is given. */
  workflowLink?: WorkflowLink;
  /** The space is a linked Meatspace's, where a prompt is all that's scheduled from here. */
  linked?: boolean;
  onClose: () => void;
};

type WorkflowLink = { spaceId?: string | undefined; onOpen: (id: string) => void };

/** A task's dialog: New schedule creates one; a task saves as you edit it, and lists its runs. */
export function TaskDialog({ task, ...props }: Props) {
  return task ? <EditTask task={task} {...props} /> : <NewTask {...props} />;
}

function NewTask({ spaces, newIn = HOME_SPACE_ID, workflow, onCreated, linked, onClose }: Props) {
  const [draft, setDraft] = useState<Draft>(() => ({
    ...newDraft(newIn),
    ...(workflow && { name: workflow.name, does: "workflow", workflow: workflow.id }),
  }));
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();
  const req = toRequest(draft);
  const create = async () => {
    if (!req) return;
    setCreating(true);
    setError(undefined);
    try {
      const made = await createTask(req);
      onCreated?.(made);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setCreating(false);
    }
  };
  return (
    <TaskFields
      title="New schedule"
      linked={linked}
      spaces={spaces}
      draft={draft}
      onChange={setDraft}
      dialog={{
        primary: creating ? "Creating…" : "Create",
        primaryDisabled: creating || !req,
        onPrimary: () => void create(),
        onClose,
      }}
    >
      {error && <ErrorState message={error} />}
    </TaskFields>
  );
}

function EditTask({
  spaces,
  task,
  openRun,
  workflowLink = {
    spaceId: task.spaceId,
    onOpen: (id) => navigate(keepingNav({ view: "space", space: task.spaceId, tab: "tasks", workflow: id })),
  },
  linked,
  onClose,
}: Props & { task: TaskView }) {
  const { file, draft, setDraft, loadError, state, reload, flush, unsaved } = useAutosavedFile({
    load: () => getTask(task.id),
    // Only a valid draft is saved.
    save: (d: Draft, f: TaskView) => saveTask(task.id, toRequest(d) as CreateTaskRequest, f),
    toDraft,
    valid: (d) => !!toRequest(d),
    words: linked ? (d) => [d.name, d.schedule, d.prompt].join("\n") : undefined,
  });
  const [removing, setRemoving] = useState(false);
  /** The workflow to go to, once it's been asked whether what couldn't be saved can go. */
  const [leavingFor, setLeavingFor] = useState<string>();
  const goTo = (id: string) => {
    onClose();
    workflowLink.onOpen(id);
  };
  // Saved first, so the table behind shows the edit.
  const close = () => void flush().finally(onClose);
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
  if (leavingFor !== undefined)
    return (
      <UnsavedDialog
        what="Your last changes to this schedule couldn't be saved."
        onDiscard={() => goTo(leavingFor)}
        onStay={() => setLeavingFor(undefined)}
      />
    );
  const footer = (
    <>
      <DeleteButton onClick={() => void flush().finally(() => setRemoving(true))} />
      {draft && <SaveStatus state={state} />}
    </>
  );
  const notice = task.held && draft && (
    <HeldNotice task={task} now={hostOf(spaces.space(draft.spaceId))} flush={flush} />
  );
  if (loadError || !draft || !file)
    return (
      <TaskFields title={task.name} spaces={spaces} dialog={{ onClose: close, footer }}>
        {loadError ? <ErrorState message={loadError} onRetry={reload} /> : <LoadingState />}
      </TaskFields>
    );
  return (
    <TaskFields
      title={task.name}
      linked={linked}
      spaces={spaces}
      draft={draft}
      machine={task.action.kind === "process" ? (task.machine ?? meatspaceHost()) : undefined}
      held={task.held}
      notice={notice}
      onChange={setDraft}
      workflowLink={{
        spaceId: workflowLink.spaceId,
        onOpen: (id) => void flush().then(() => (unsaved() ? setLeavingFor(id) : goTo(id))),
      }}
      dialog={{ onClose: close, footer }}
    >
      <TaskRuns
        id={task.id}
        version={`${task.lastRun}${task.running}`}
        command={task.action.kind === "process"}
        openNewest={openRun}
      />
    </TaskFields>
  );
}

/** A command that doesn't run since its space moved, and the way to have it run where the space is. */
function HeldNotice({ task, now, flush }: { task: TaskView; now: string; flush: () => Promise<unknown> }) {
  const [error, setError] = useState<string>();
  const here = async () => {
    setError(undefined);
    try {
      await flush();
      await runTaskHere(task.id);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <div className="ms-state ms-state-error ms-task-held" role="alert">
      <span className="ms-state-message">
        Doesn't run: this command was saved for {machineName(task.machine ?? meatspaceHost())}, and its space is now on{" "}
        {machineName(now)}. Check the paths it names.
      </span>
      <button type="button" onClick={() => void here()}>
        Use {machineName(now)}
      </button>
      {error && <ErrorState message={error} />}
    </div>
  );
}

/** The dialog with the task's fields (once there's a draft), then `children`. */
function TaskFields({
  title,
  spaces,
  draft,
  machine,
  held,
  notice,
  onChange,
  workflowLink,
  dialog,
  linked,
  children,
}: {
  linked?: boolean;
  title: string;
  spaces: Spaces;
  draft?: Draft;
  /** The machine a command is saved for, if that isn't its space's. */
  machine?: string;
  /** The command doesn't run there, as its space has moved. */
  held?: boolean;
  notice?: ReactNode;
  onChange?: (d: Draft) => void;
  workflowLink?: WorkflowLink | undefined;
  dialog: { onClose: () => void; footer?: ReactNode } & (
    | { primary: string; primaryDisabled: boolean; onPrimary: () => void }
    | { primary?: never }
  );
  children?: ReactNode;
}) {
  const [browsing, setBrowsing] = useState(false);
  const set = (patch: Partial<Draft>) => draft && onChange?.({ ...draft, ...patch });
  const space = draft && spaces.space(draft.spaceId);
  const options = spaceOptions(spaces);
  const badSchedule = !!draft && !CronSchedule.safeParse(draft.schedule).success;
  return (
    <>
      <Dialog wide title={title} {...dialog}>
        {notice}
        {draft && (
          <>
            <TextField label="Name" required value={draft.name} onChange={(e) => set({ name: e.target.value })} />
            <Select label="Space" options={options} value={draft.spaceId} onChange={(spaceId) => set({ spaceId })} />
            {!linked && (
              <RadioOptions
                label="Does"
                options={DOES}
                value={draft.does}
                onChange={(does) => set({ does: does as Does })}
              />
            )}
            {draft.does === "workflow" ? (
              <WorkflowPicker value={draft.workflow} link={workflowLink} onChange={(workflow) => set({ workflow })} />
            ) : draft.does === "prompt" ? (
              <TextArea
                label="Prompt"
                required
                rows={4}
                value={draft.prompt}
                onChange={(e) => set({ prompt: e.target.value })}
              />
            ) : (
              <>
                <TextArea
                  label={held ? "Command" : commandLabel(machine ?? hostOf(space))}
                  mono
                  required
                  rows={2}
                  value={draft.command}
                  onChange={(e) => set({ command: e.target.value })}
                />
                {/* In the space's folder, unless another is picked. */}
                <FolderField
                  label="Folder"
                  path={draft.cwd ?? (held ? undefined : space?.folder)}
                  {...(held && { placeholder: "The space's folder" })}
                  // A task being edited saves as you go: its folder only once it's typed and left.
                  {...(dialog.primary === undefined
                    ? { onCommit: (cwd: string) => set({ cwd }) }
                    : { onEdit: (cwd: string) => set({ cwd }) })}
                  onBrowse={() => setBrowsing(true)}
                />
                <TextField
                  label="Stop after (minutes)"
                  type="number"
                  min={1}
                  max={MOST_TIMEOUT_MINUTES}
                  placeholder="Never"
                  error={
                    validMinutes(draft.minutes)
                      ? undefined
                      : `Enter a whole number from 1 to ${MOST_TIMEOUT_MINUTES}, or leave it empty.`
                  }
                  value={draft.minutes}
                  onChange={(e) => set({ minutes: e.target.value })}
                />
              </>
            )}
            <TextField
              label="Schedule"
              className="ms-mono"
              required
              error={badSchedule ? "Enter a cron schedule, like 0 9 * * *." : undefined}
              hint={
                badSchedule
                  ? undefined
                  : (scheduleWords(draft.schedule.trim()) ?? "Cron: minute, hour, day of month, month, day of week.")
              }
              aside={<InfoCard label="Schedule">{SCHEDULE_INFO}</InfoCard>}
              value={draft.schedule}
              onChange={(e) => set({ schedule: e.target.value })}
            />
            <Select
              label="Send the result to"
              options={[{ value: NO_OUTPUT, label: "None", apart: true }, ...options]}
              value={draft.output}
              onChange={(output) => set({ output })}
            />
            <Switch
              label="Show in What's new"
              checked={draft.showInWhatsNew}
              onChange={(showInWhatsNew) => set({ showInWhatsNew })}
            />
            <Switch label="On" checked={draft.enabled} onChange={(enabled) => set({ enabled })} />
          </>
        )}
        {children}
      </Dialog>
      {browsing && (
        <HostFolderBrowser
          host={hostOf(space)}
          onChoose={(cwd) => {
            set({ cwd });
            setBrowsing(false);
          }}
          onClose={() => setBrowsing(false)}
        />
      )}
    </>
  );
}

/** Which workflow a schedule runs; one that's gone stays picked, says so and has no link. */
function WorkflowPicker({
  value,
  link,
  onChange,
}: {
  value: string;
  link?: WorkflowLink | undefined;
  onChange: (id: string) => void;
}) {
  const { list: flows, error, refresh } = useFlows();
  if (!flows) return error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />;
  const options = flows.map((f) => ({ value: f.id, label: f.fromHost ? `${f.name} (from ${f.fromHost})` : f.name }));
  const there = flows.some((f) => f.id === value);
  if (!there) options.unshift({ value, label: value ? `${value} (deleted)` : "Pick a workflow" });
  return (
    <Select
      label="Workflow"
      aside={
        there &&
        link && (
          <FlowLink id={value} spaceId={link.spaceId} onOpen={link.onOpen}>
            Go to workflow
          </FlowLink>
        )
      }
      options={options}
      value={value}
      onChange={onChange}
    />
  );
}

const SCHEDULE_INFO =
  "A cron expression in the server's time zone: minute, hour, day of the month, month and day of the week. “0 9 * * *” runs daily at 09:00, “*/15 * * * *” every 15 minutes, “0 9 * * 1” on Mondays at 09:00.";
