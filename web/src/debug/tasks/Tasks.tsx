import {
  type ActivityEvent,
  ActivityPage,
  type CreateTaskRequest,
  HOME_SPACE_ID,
  type TaskView,
  TaskViewList,
} from "@meatspace/shared";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { ApiError, api, errorText, postJson, putJson } from "../../api";

type Kind = "prompt" | "process" | "workflow";
type Draft = {
  id?: string;
  name: string;
  spaceId: string;
  schedule: string;
  kind: Kind;
  /** The prompt, or the command. */
  text: string;
  cwd: string;
  /** The Result to space's id, or "". */
  output: string;
  enabled: boolean;
  showInWhatsNew: boolean;
};
const empty = (): Draft => ({
  name: "",
  spaceId: HOME_SPACE_ID,
  schedule: "0 9 * * *",
  kind: "prompt",
  text: "",
  cwd: "",
  output: "",
  enabled: true,
  showInWhatsNew: true,
});

function toRequest(d: Draft): CreateTaskRequest {
  return {
    name: d.name,
    spaceId: d.spaceId,
    schedule: d.schedule,
    action:
      d.kind === "process"
        ? { kind: "process", command: d.text, ...(d.cwd ? { cwd: d.cwd } : {}) }
        : d.kind === "workflow"
          ? { kind: "workflow", workflow: d.text }
          : { kind: "prompt", text: d.text },
    ...(d.output ? { output: { spaceId: d.output } } : {}),
    enabled: d.enabled,
    showInWhatsNew: d.showInWhatsNew,
  };
}

function toDraft(t: TaskView): Draft {
  const { action } = t;
  return {
    ...empty(),
    id: t.id,
    name: t.name,
    spaceId: t.spaceId,
    schedule: t.schedule,
    kind: action.kind,
    text: action.kind === "process" ? action.command : action.kind === "workflow" ? action.workflow : action.text,
    cwd: action.kind === "process" ? (action.cwd ?? "") : "",
    output: t.output?.spaceId ?? "",
    enabled: t.enabled,
    showInWhatsNew: t.showInWhatsNew,
  };
}

const describeRun = (e: ActivityEvent) =>
  e.type === "task_run_started"
    ? `started (${e.trigger})`
    : e.type === "task_run_ended"
      ? `${e.outcome}${e.prompted ? ` in session ${e.prompted.slice(0, 8)}` : ""}${e.exitCode != null ? `, exit ${e.exitCode}` : ""}${e.error ? `: ${e.error}` : ""}`
      : e.type === "error"
        ? `error: ${e.message}`
        : e.type;

/** A task's runs, newest first, from its activity log. */
function Runs({ id }: { id: string }) {
  const [events, setEvents] = useState<ActivityEvent[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    api(`/api/activity/sessions/task-${id}`)
      .then(async (r) => setEvents(ActivityPage.parse(await r.json()).events))
      .catch((e) => (e instanceof ApiError && e.status === 404 ? setEvents([]) : setError(errorText(e))));
  }, [id]);
  if (error) return <p role="alert">{error}</p>;
  if (!events) return null;
  if (!events.length) return <p>No runs yet.</p>;
  return (
    <ul>
      {events.toReversed().map((e) => (
        <li key={e.seq}>
          {new Date(e.ts).toLocaleString()} {describeRun(e)}
          {e.type === "task_run_ended" && e.output ? <pre>{e.output}</pre> : null}
        </li>
      ))}
    </ul>
  );
}

/** Scheduled tasks, each on a space: add, edit, enable or disable, run now, remove, and each one's recent runs. */
export function Tasks() {
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [draft, setDraft] = useState<Draft>(empty());
  const [shown, setShown] = useState<string>();
  const [error, setError] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      setTasks(TaskViewList.parse(await (await api("/api/tasks")).json()));
      setError(undefined);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);

  const act = async (action: () => Promise<unknown>, reset = false) => {
    setError(undefined);
    try {
      await action();
      if (reset) setDraft(empty());
    } catch (e) {
      setError(errorText(e));
    }
    await refresh();
  };
  const path = (id: string) => `/api/tasks/${encodeURIComponent(id)}`;
  const save = (e: FormEvent) => {
    e.preventDefault();
    const body = toRequest(draft);
    void act(() => (draft.id ? putJson(path(draft.id), body) : postJson("/api/tasks", body)), true);
  };
  const toggle = (t: TaskView) => act(() => putJson(path(t.id), toRequest({ ...toDraft(t), enabled: !t.enabled })));

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const describeAction = (t: TaskView) =>
    t.action.kind === "process"
      ? `runs \`${t.action.command}\` in ${t.action.cwd ?? "the space's folder"}`
      : t.action.kind === "workflow"
        ? `runs the workflow ${t.action.workflow}`
        : "prompts its agent";

  return (
    <section>
      <h2>Scheduled tasks</h2>
      <button type="button" onClick={() => void refresh()}>
        Refresh
      </button>
      {error && <p role="alert">{error}</p>}
      {tasks.length ? (
        <ul>
          {tasks.map((t) => (
            <li key={t.id}>
              <strong>{t.name}</strong> on {t.spaceId} <code>{t.schedule}</code> {describeAction(t)}
              {t.output ? `, result to ${t.output.spaceId}` : ""}. {t.enabled ? "" : "Disabled. "}
              {t.showInWhatsNew ? "" : "Not in What's new. "}
              {t.running ? "Running. " : ""}
              {t.orphaned ? "Orphaned: its space or Result to space is gone. " : ""}
              Last run {t.lastRun ? new Date(t.lastRun).toLocaleString() : "never"}, next{" "}
              {t.nextRun ? new Date(t.nextRun).toLocaleString() : "none"}.{" "}
              <button
                type="button"
                disabled={!t.enabled || t.running}
                onClick={() => void act(() => api(`${path(t.id)}/run`, { method: "POST" }))}
              >
                Run now
              </button>{" "}
              <button type="button" onClick={() => void toggle(t)}>
                {t.enabled ? "Disable" : "Enable"}
              </button>{" "}
              <button type="button" onClick={() => setDraft(toDraft(t))}>
                Edit
              </button>{" "}
              <button type="button" onClick={() => setShown(shown === t.id ? undefined : t.id)}>
                {shown === t.id ? "Hide runs" : "Runs"}
              </button>{" "}
              <button type="button" onClick={() => void act(() => api(path(t.id), { method: "DELETE" }))}>
                Remove
              </button>
              {shown === t.id && <Runs key={t.lastRun} id={t.id} />}
            </li>
          ))}
        </ul>
      ) : (
        <p>None.</p>
      )}
      <form onSubmit={save}>
        <h3>{draft.id ? `Edit ${draft.name}` : "New task"}</h3>
        <label>
          Name <input value={draft.name} onChange={(e) => set({ name: e.target.value })} />
        </label>{" "}
        <label>
          Cron <input size={14} value={draft.schedule} onChange={(e) => set({ schedule: e.target.value })} />
        </label>{" "}
        <label>
          Space <input size={10} value={draft.spaceId} onChange={(e) => set({ spaceId: e.target.value })} />
        </label>{" "}
        <label>
          Does{" "}
          <select value={draft.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>
            <option value="prompt">prompt</option>
            <option value="process">command</option>
            <option value="workflow">workflow (its id)</option>
          </select>
        </label>{" "}
        {draft.kind === "process" && (
          <input
            aria-label="Folder"
            placeholder="folder (default: the space's)"
            value={draft.cwd}
            onChange={(e) => set({ cwd: e.target.value })}
          />
        )}{" "}
        <label>
          Result to{" "}
          <input
            size={10}
            placeholder="no space"
            value={draft.output}
            onChange={(e) => set({ output: e.target.value })}
          />
        </label>{" "}
        <label>
          <input
            type="checkbox"
            checked={draft.showInWhatsNew}
            onChange={(e) => set({ showInWhatsNew: e.target.checked })}
          />{" "}
          Show in What's new
        </label>{" "}
        <label>
          <input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Enabled
        </label>
        <br />
        <textarea
          aria-label={draft.kind === "process" ? "Command" : "Prompt"}
          placeholder={draft.kind === "process" ? "command (sh -c)" : "prompt"}
          rows={3}
          cols={60}
          value={draft.text}
          onChange={(e) => set({ text: e.target.value })}
        />
        <br />
        <button type="submit">{draft.id ? "Save" : "Add"}</button>
        {draft.id && (
          <button type="button" onClick={() => setDraft(empty())}>
            Cancel
          </button>
        )}
      </form>
    </section>
  );
}
