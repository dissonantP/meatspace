import { type TaskEntry, TaskList as TaskListShape, type TaskStatus, TaskText } from "@meatspace/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, api, errorText, patchJson, postJson } from "../api";
import { Icon, IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { usePolled } from "../usePolled";
import { EditBox } from "./EditBox";
import { agoOf } from "./PermissionCard";
import "./task-list.css";

const POLL_MS = 5_000;
const parse = (body: unknown) => TaskListShape.parse(body);

/**
 * The list in one line: what it leads with, its label if that holds (nothing is being done "now" by an agent that isn't
 * `working`), and how much else is on it.
 */
export function summaryOf(entries: TaskEntry[], working: boolean) {
  const now = entries.filter((e) => e.status === "now");
  const first = now[0] ?? entries[0];
  if (!first) return undefined;
  const label = !now.length ? "Next:" : working ? "Now:" : undefined;
  const more = entries.length - 1;
  const rest = more ? `${more} more${working && now.length === 1 ? " next" : ""}` : undefined;
  return { text: first.text, label, rest };
}

/**
 * The space's task list, a strip joined to the top of the message box: one line with what the agent works on now and how much is next,
 * which opens to the entries, each of which you can edit, mark as now or next, or remove. Nothing while it's empty,
 * until `adding` changes: that opens it on a new entry. Only while the agent is `working` does it say "Now";
 * otherwise it says how old the list is (a phone's closed line leaves that to the open one). On the tracker, with no box under it, it `startsOpen`.
 */
export function TaskList({
  spaceId,
  working,
  adding,
  startsOpen = false,
}: {
  spaceId: string;
  working: boolean;
  adding: number;
  startsOpen?: boolean;
}) {
  const url = `/api/spaces/${encodeURIComponent(spaceId)}/task-list`;
  // A read that fails keeps the list there was; the next one tries again.
  const { value, refresh } = usePolled(url, parse, POLL_MS);
  const [open, setOpen] = useState(startsOpen);
  /** The entry being edited, as it was when opened, or one being added (no id). A new object each time it's opened. */
  const [editing, setEditing] = useState<{ id?: string; text: string }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const asked = useRef(adding);
  useEffect(() => {
    if (asked.current === adding) return;
    asked.current = adding;
    setOpen(true);
    // One being edited stays, with what you've typed.
    setEditing((was) => was ?? { text: "" });
  }, [adding]);

  const entries = value?.entries ?? [];
  const summary = summaryOf(entries, working);
  // The agent's next list starts as this one did.
  const gone = !!value && !summary && !editing;
  useEffect(() => {
    if (gone) setOpen(startsOpen);
  }, [gone, startsOpen]);
  if (!summary && !editing && !error) return null;

  const entryUrl = (id: string) => `${url}/${encodeURIComponent(id)}`;
  const act = async (what: Promise<unknown>) => {
    setError(undefined);
    try {
      await what;
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      await refresh();
    }
  };
  const save = async (text: string) => {
    const add = () => postJson(url, { text });
    const saved =
      editing?.id === undefined
        ? add()
        : patchJson(entryUrl(editing.id), { text }).catch((e) => {
            // The agent took the entry off or reworded it meanwhile: what you wrote is added instead of lost.
            if (e instanceof ApiError && e.status === 404) return add();
            throw e;
          });
    setSaving(true);
    // Closed or another opened meanwhile, that one stays.
    if (await act(saved)) setEditing((now) => (now === editing ? undefined : now));
    setSaving(false);
  };
  const toggle = () => {
    setOpen(!open);
    setError(undefined);
  };

  const box = editing && (
    <EditBox
      // Its own key among the rows, so it keeps what you've typed when the list changes around it.
      key={`edit:${editing.id}`}
      label={editing.id === undefined ? "New task" : "Edit task"}
      placeholder={editing.id === undefined ? "New task" : undefined}
      text={editing.text}
      maxLength={TaskText.maxLength ?? undefined}
      saving={saving}
      onSave={(text) => void save(text)}
      onClose={() => setEditing(undefined)}
    />
  );
  const inPlace = editing && entries.some((e) => e.id === editing.id);
  const rows: ReactNode[] = entries.map((e) =>
    inPlace && e.id === editing.id ? (
      box
    ) : (
      <Entry
        key={e.id}
        entry={e}
        doing={working && e.status === "now"}
        editable={!editing}
        onStatus={(status) => void act(patchJson(entryUrl(e.id), { status }))}
        onEdit={() => setEditing({ id: e.id, text: e.text })}
        onRemove={() => void act(api(entryUrl(e.id), { method: "DELETE" }))}
      />
    ),
  );
  if (box && !inPlace) rows.push(box);

  return (
    <section className="ms-tasklist" aria-label="Task list">
      <Row
        // In the columns of the message box's buttons under it, so what the line says starts where your text does.
        icons={
          <>
            <Icon name="tasks" />
            <Icon name={open ? "down" : "right"} />
          </>
        }
        onOpen={toggle}
        expanded={open}
        title={open ? undefined : summary?.text}
      >
        {/* Open, the entries are right there, so the line only names them. */}
        {open || !summary ? (
          <span className="ms-tasklist-name">Tasks</span>
        ) : (
          <>
            {summary.label && (
              <span className="ms-tasklist-meta" data-label={summary.label}>
                {summary.label}
              </span>
            )}
            <span className="ms-tasklist-first">{summary.text}</span>
            {summary.rest && (
              <>
                <span className="ms-tasklist-meta ms-tasklist-rest">· {summary.rest}</span>
                <span className="ms-tasklist-meta ms-tasklist-count">+{entries.length - 1}</span>
              </>
            )}
          </>
        )}
        {summary && !working && value?.updatedAt && (
          <span className="ms-tasklist-meta ms-tasklist-age">· {agoOf(value.updatedAt)}</span>
        )}
      </Row>
      {error && <ErrorState message={error} onDismiss={() => setError(undefined)} />}
      {open && <div className="ms-tasklist-entries">{rows}</div>}
      {/* Outside the scrolling entries, so it's always in reach. */}
      {open && !editing && (
        <Row icons={<Icon name="plus" />} onOpen={() => setEditing({ text: "" })} muted>
          Add
        </Row>
      )}
    </section>
  );
}

function Entry({
  entry,
  doing,
  editable,
  onStatus,
  onEdit,
  onRemove,
}: {
  entry: TaskEntry;
  /** It's being done right now, not just marked so. */
  doing: boolean;
  /** Not while another is being edited, which would lose what's typed there. */
  editable: boolean;
  onStatus: (status: TaskStatus) => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const now = entry.status === "now";
  return (
    <div className="ms-task" data-doing={doing || undefined}>
      <Row
        icons={
          <button
            type="button"
            className="ghost ms-task-status"
            title={now ? "Mark as next" : "Mark as now"}
            onClick={() => onStatus(now ? "next" : "now")}
          >
            {now ? "Now" : "Next"}
          </button>
        }
        actions={
          <>
            <IconButton name="edit" label="Edit" className="ghost" disabled={!editable} onClick={onEdit} />
            <IconButton name="x" label="Remove" className="ghost" onClick={onRemove} />
          </>
        }
      >
        {entry.text}
      </Row>
    </div>
  );
}
