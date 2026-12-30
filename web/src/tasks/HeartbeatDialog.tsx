import {
  ALL_DAYS,
  type CreateTaskRequest,
  dayName,
  HOME_SPACE_ID,
  heartbeatCron,
  heartbeatOf,
  type TaskView,
  WEEK_ORDER,
} from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { errorText } from "../api";
import { useAutosavedFile } from "../ui/autosave";
import { ConfirmDelete, DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { RadioOptions, Switch, TextArea, TextField } from "../ui/Field";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { TaskRuns } from "./TaskRuns";
import { createTask, deleteTask, getTask, saveTask } from "./tasks";

const HEARTBEAT_NAME = "Heartbeat";
const WEEKDAYS = [1, 2, 3, 4, 5];
const REPEATS = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
];

/** A heartbeat as its form edits it. `days` is kept while Daily is picked, so switching back restores it. */
type Draft = { weekly: boolean; days: number[]; time: string; prompt: string; enabled: boolean };

const newDraft = (): Draft => ({ weekly: false, days: WEEKDAYS, time: "09:00", prompt: "", enabled: true });

/** Whether a prompt schedule is a heartbeat: its cron is a time of day on some weekdays. */
export const isHeartbeat = (t: TaskView) => t.action.kind === "prompt" && !!heartbeatOf(t.schedule);

function toDraft(t: TaskView): Draft {
  const beat = heartbeatOf(t.schedule);
  const days = beat?.days ?? ALL_DAYS;
  return {
    weekly: days.length < 7,
    days: days.length < 7 ? days : WEEKDAYS,
    time: beat?.time ?? "09:00",
    prompt: t.action.kind === "prompt" ? t.action.text : "",
    enabled: t.enabled,
  };
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const valid = (d: Draft) => TIME.test(d.time) && !!d.prompt.trim() && (!d.weekly || d.days.length > 0);

/** The draft as the schedule's fields; the rest (name, result space, What's new) is `base`'s. */
const toRequest = (d: Draft, base: CreateTaskRequest): CreateTaskRequest => ({
  ...base,
  schedule: heartbeatCron({ days: d.weekly ? d.days : ALL_DAYS, time: d.time }),
  action: { kind: "prompt", text: d.prompt.trim() },
  enabled: d.enabled,
});

type Props = {
  /** The heartbeat to show, or none for New heartbeat. */
  task?: TaskView;
  /** The space a new heartbeat is for. */
  spaceId?: string;
  openRun?: boolean;
  /** The space is a linked Meatspace's. */
  linked?: boolean;
  onClose: () => void;
};

/** The simple form for a heartbeat: daily or weekly (its weekdays), the time of day, and the prompt. */
export function HeartbeatDialog({ task, ...props }: Props) {
  return task ? <EditHeartbeat task={task} {...props} /> : <NewHeartbeat {...props} />;
}

function NewHeartbeat({ spaceId = HOME_SPACE_ID, onClose }: Props) {
  const [draft, setDraft] = useState(newDraft);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();
  const create = async () => {
    setCreating(true);
    setError(undefined);
    try {
      await createTask(
        toRequest(draft, { name: HEARTBEAT_NAME, spaceId, schedule: "", action: { kind: "prompt", text: "" } }),
      );
      onClose();
    } catch (e) {
      setError(errorText(e));
      setCreating(false);
    }
  };
  return (
    <Heartbeat
      title="New heartbeat"
      draft={draft}
      onChange={setDraft}
      dialog={{
        primary: creating ? "Creating…" : "Create",
        primaryDisabled: creating || !valid(draft),
        onPrimary: () => void create(),
        onClose,
      }}
    >
      {error && <ErrorState message={error} />}
    </Heartbeat>
  );
}

function EditHeartbeat({ task, openRun, linked, onClose }: Props & { task: TaskView }) {
  const { file, draft, setDraft, loadError, state, reload, flush } = useAutosavedFile({
    load: () => getTask(task.id),
    save: (d: Draft, f: TaskView) => saveTask(task.id, toRequest(d, f), f),
    toDraft,
    valid,
    words: linked ? (d) => `${d.time}\n${d.prompt}` : undefined,
  });
  const [removing, setRemoving] = useState(false);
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
  const footer = (
    <>
      <DeleteButton onClick={() => void flush().finally(() => setRemoving(true))} />
      {draft && <SaveStatus state={state} />}
    </>
  );
  const ready = !loadError && draft && file;
  return (
    <Heartbeat
      title={task.name}
      draft={ready ? draft : undefined}
      onChange={setDraft}
      editing
      dialog={{ onClose: close, footer }}
    >
      {ready ? (
        <TaskRuns id={task.id} version={`${task.lastRun}${task.running}`} openNewest={openRun} />
      ) : loadError ? (
        <ErrorState message={loadError} onRetry={reload} />
      ) : (
        <LoadingState />
      )}
    </Heartbeat>
  );
}

function Heartbeat({
  title,
  draft,
  onChange,
  editing,
  dialog,
  children,
}: {
  title: string;
  draft?: Draft;
  onChange: (d: Draft) => void;
  /** Whether it's saved as you edit, which adds Enabled. */
  editing?: boolean;
  dialog: { onClose: () => void; footer?: ReactNode } & (
    | { primary: string; primaryDisabled: boolean; onPrimary: () => void }
    | { primary?: never }
  );
  children?: ReactNode;
}) {
  const set = (patch: Partial<Draft>) => draft && onChange({ ...draft, ...patch });
  const toggle = (day: number) =>
    draft && set({ days: draft.days.includes(day) ? draft.days.filter((d) => d !== day) : [...draft.days, day] });
  return (
    <Dialog wide title={title} {...dialog}>
      {draft && (
        <>
          <RadioOptions
            label="Repeat"
            options={REPEATS}
            value={draft.weekly ? "weekly" : "daily"}
            onChange={(v) => set({ weekly: v === "weekly" })}
          />
          {draft.weekly && (
            <fieldset className="ms-field ms-heartbeat-days">
              <legend>On</legend>
              <div className="ms-heartbeat-day-opts">
                {WEEK_ORDER.map((d) => (
                  <label key={d} className="ms-radio-opt">
                    <input type="checkbox" checked={draft.days.includes(d)} onChange={() => toggle(d)} />
                    <abbr title={dayName(d)}>{dayName(d).slice(0, 3)}</abbr>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <TextField
            label="Time"
            type="time"
            required
            error={TIME.test(draft.time) ? undefined : "Enter a time."}
            value={draft.time}
            onChange={(e) => set({ time: e.target.value })}
          />
          <TextArea
            label="Prompt"
            required
            rows={4}
            value={draft.prompt}
            onChange={(e) => set({ prompt: e.target.value })}
          />
          {editing && <Switch label="Enabled" checked={draft.enabled} onChange={(enabled) => set({ enabled })} />}
        </>
      )}
      {children}
    </Dialog>
  );
}
