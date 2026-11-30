import { type CreateRoleRequest, type Role, RoleList } from "@meatspace/shared";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api, errorText, postJson } from "../../api";
import { type RoleDraft as Draft, emptyRole as empty, fromDraft, toDraft } from "../../roles";

/** Roles (agent templates): the list, files that don't parse, and a form to create or edit one. */
export function Roles() {
  const [roles, setRoles] = useState<RoleList>([]);
  /** The role being edited (with the version it was loaded at), or undefined for a new one. */
  const [editing, setEditing] = useState<Role>();
  const [draft, setDraft] = useState<Draft>(empty);
  const [error, setError] = useState<string>();

  const refresh = useCallback(() => {
    api("/api/roles")
      .then((res) => res.json())
      .then((body) => setRoles(RoleList.parse(body)))
      .catch((e) => setError(errorText(e)));
  }, []);
  useEffect(refresh, [refresh]);

  const run = async (action: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await action();
      setEditing(undefined);
      setDraft(empty);
    } catch (e) {
      setError(errorText(e));
    }
    refresh();
  };

  function save(e: FormEvent) {
    e.preventDefault();
    void run(() =>
      editing
        ? api(`/api/roles/${editing.id}`, {
            method: "PUT",
            headers: { "content-type": "application/json", "if-match": editing.version },
            body: JSON.stringify(fromDraft(draft)),
          })
        : postJson("/api/roles", { id: draft.id, ...fromDraft(draft) } satisfies CreateRoleRequest),
    );
  }

  const remove = (r: Role) =>
    run(() => api(`/api/roles/${r.id}`, { method: "DELETE", headers: { "if-match": r.version } }));

  const field = (key: Exclude<keyof Draft, "tools">, label: string, disabled = false) => (
    <label>
      {label}{" "}
      <input value={draft[key]} disabled={disabled} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
    </label>
  );

  return (
    <section>
      <h2>Roles</h2>
      <button type="button" onClick={refresh}>
        Refresh
      </button>
      {error && <p role="alert">{error}</p>}
      <ul>
        {roles.map((r) =>
          "error" in r ? (
            <li key={r.id}>
              <code>{r.id}</code> · doesn't parse: {r.error}
            </li>
          ) : (
            <li key={r.id}>
              <button
                type="button"
                aria-pressed={editing?.id === r.id}
                onClick={() => {
                  setEditing(r);
                  setDraft(toDraft(r));
                }}
              >
                {r.name}
              </button>{" "}
              <code>{r.id}</code> · {r.model ?? "default model"} · {r.tools?.join(", ") ?? "all tools"} · version{" "}
              <code>{r.version}</code>{" "}
              <button type="button" onClick={() => remove(r)}>
                Delete
              </button>
            </li>
          ),
        )}
      </ul>
      <form onSubmit={save}>
        <h3>{editing ? `Edit ${editing.id}` : "New role"}</h3>
        {field("id", "Id", !!editing)} {field("name", "Name")} {field("description", "Description")}{" "}
        {field("model", "Model")} {field("permissionMode", "Starting mode")}{" "}
        <label>
          Tools (comma-separated, empty for all){" "}
          <input
            value={draft.tools?.join(", ") ?? ""}
            onChange={(e) => {
              const tools = e.target.value.split(",").map((t) => t.trim());
              setDraft({ ...draft, tools: tools.some(Boolean) ? tools : null });
            }}
          />
        </label>
        <textarea
          aria-label="Prompt"
          rows={6}
          cols={80}
          value={draft.prompt}
          onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
        />
        <button type="submit">{editing ? "Save" : "Create"}</button>
        {editing && (
          <button
            type="button"
            onClick={() => {
              setEditing(undefined);
              setDraft(empty);
            }}
          >
            New instead
          </button>
        )}
      </form>
    </section>
  );
}
