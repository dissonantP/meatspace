import type { Day, Todo } from "@meatspace/shared";
import { type FormEvent, type ReactNode, useState } from "react";
import { api, errorText, patchJson, postJson } from "../api";
import { Glyph, IconButton } from "../ui/Icon";
import { ErrorState } from "../ui/StatePatterns";
import { waiting } from "./days";

const urlOf = (t: Todo) => `/api/daily/todos/${t.id}`;

/** A todo's box, ticked once it's done; `children` is the checkbox itself, where it can be changed. */
export function Tick({ done, children }: { done: boolean; children?: ReactNode }) {
  return (
    <span className="ms-tick" data-done={done || undefined}>
      {children}
      {done && <Glyph name="check" />}
    </span>
  );
}

type TodosProps = { todos: Todo[]; day: Day; today: Day; refresh: () => Promise<unknown> };

/** The todos of today or a later day, each changed in place, and a field that adds one to it. */
export function Todos({ todos, day, today, refresh }: TodosProps) {
  const [failed, setFailed] = useState<string>();
  const [adding, setAdding] = useState("");

  /** Makes a change and shows the list after it, or why it failed; whether it worked. */
  const change = async (what: () => Promise<unknown>) => {
    setFailed(undefined);
    try {
      await what();
      await refresh();
      return true;
    } catch (e) {
      setFailed(errorText(e));
      return false;
    }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const text = adding.trim();
    if (text && (await change(() => postJson("/api/daily/todos", { text, day }))))
      setAdding((now) => (now.trim() === text ? "" : now));
  };

  return (
    <>
      <ul>
        {todos.map((t) => (
          <li key={t.id} className="ms-todo" data-done={!!t.done || undefined}>
            <Tick done={!!t.done}>
              <input
                type="checkbox"
                aria-label={`Done: ${t.text}`}
                checked={!!t.done}
                onChange={(e) => {
                  const done = e.currentTarget.checked;
                  void change(() => patchJson(urlOf(t), { done }));
                }}
              />
            </Tick>
            <TodoText todo={t} save={(text) => change(() => patchJson(urlOf(t), { text }))} />
            <small>{waiting(t, today)}</small>
            <IconButton
              name="x"
              label="Remove"
              className="ghost"
              onClick={() => void change(() => api(urlOf(t), { method: "DELETE" }))}
            />
          </li>
        ))}
      </ul>
      {failed && <ErrorState message={failed} onDismiss={() => setFailed(undefined)} />}
      <form className="ms-todo-add" onSubmit={add}>
        <input
          aria-label="Add a todo"
          placeholder="Add a todo"
          value={adding}
          onChange={(e) => setAdding(e.currentTarget.value)}
        />
      </form>
    </>
  );
}

/** A todo's text, saved on Enter or on leaving it; Esc, or leaving it empty, puts it back. */
function TodoText({ todo, save }: { todo: Todo; save: (text: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<string>();
  const leave = async () => {
    const text = draft?.trim();
    // One that couldn't be saved stays as typed.
    if (text && text !== todo.text && !(await save(text))) return;
    setDraft(undefined);
  };
  return (
    <textarea
      rows={1}
      aria-label="Todo"
      value={draft ?? todo.text}
      onChange={(e) => setDraft(e.currentTarget.value.replaceAll("\n", " "))}
      onBlur={() => void leave()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") setDraft(undefined);
        if (e.key !== "Enter") return;
        e.preventDefault();
        e.currentTarget.blur();
      }}
    />
  );
}
