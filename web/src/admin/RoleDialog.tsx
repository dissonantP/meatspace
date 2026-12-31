import type { BadRole, Role } from "@meatspace/shared";
import { useId, useState } from "react";
import { errorText } from "../api";
import {
  createRole,
  emptyRole,
  getRole,
  groupState,
  idFrom,
  MODELS,
  MODES,
  optionsWith,
  type RoleDraft,
  setDefaultRole,
  TOOL_GROUPS,
  toDraft,
  updateRole,
} from "../roles";
import { useAutosavedFile } from "../ui/autosave";
import { DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { Select, Switch, TextArea, TextField } from "../ui/Field";
import { ReloadButton, SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { TickAll } from "../ui/TickAll";

type Props = {
  /** The role to edit, or none for New role. */
  role?: Role | BadRole;
  onDelete: (role: Role | BadRole) => void;
  onClose: () => void;
};

/** A role's dialog: New role creates one; an existing role saves as you edit it. */
export function RoleDialog({ role, onDelete, onClose }: Props) {
  if (!role) return <NewRole onClose={onClose} />;
  if ("error" in role)
    return (
      <Dialog title={role.id} onClose={onClose} footer={<DeleteButton onClick={() => onDelete(role)} />}>
        <ErrorState message={`The file doesn't parse: ${role.error}`} />
      </Dialog>
    );
  return <EditRole role={role} onDelete={onDelete} onClose={onClose} />;
}

function NewRole({ onClose }: { onClose: () => void }) {
  const [draft, setDraft] = useState(emptyRole);
  const [isDefault, setIsDefault] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();
  const create = async () => {
    setCreating(true);
    setError(undefined);
    try {
      const role = await createRole({ ...draft, id: idFrom(draft.name) });
      // It's made either way; without the star, the list shows the default didn't take.
      if (isDefault) await setDefaultRole(role.id, true).catch(() => {});
      onClose();
    } catch (e) {
      setError(errorText(e));
      setCreating(false);
    }
  };
  return (
    <Dialog
      wide
      title="New role"
      primary={creating ? "Creating…" : "Create"}
      primaryDisabled={creating}
      onPrimary={() => void create()}
      onClose={onClose}
    >
      <RoleFields draft={draft} onChange={setDraft} isDefault={isDefault} onDefault={setIsDefault} />
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}

function EditRole({ role, onDelete, onClose }: { role: Role; onDelete: (role: Role) => void; onClose: () => void }) {
  const { file, draft, setDraft, loadError, state, reload, flush } = useAutosavedFile({
    load: () => getRole(role.id),
    save: (d: RoleDraft, r: Role) => updateRole(d, r.version),
    toDraft,
    valid: (d) => !!d.name.trim(),
  });
  const [isDefault, setIsDefault] = useState(!!role.default);
  const [defaultError, setDefaultError] = useState<string>();
  const makeDefault = (on: boolean) => {
    setIsDefault(on);
    setDefaultError(undefined);
    setDefaultRole(role.id, on).catch((e) => {
      setIsDefault(!on);
      setDefaultError(errorText(e));
    });
  };
  // Saved first, so the list behind shows the edit and Delete has the file's version now.
  const close = () => void flush().finally(onClose);
  const remove = () => void flush().finally(() => onDelete(file ?? role));

  return (
    <Dialog
      wide
      title={file?.name ?? role.name}
      onClose={close}
      footer={
        <>
          <DeleteButton onClick={remove} />
          {draft && <SaveStatus state={state} action={<ReloadButton onClick={reload} />} />}
        </>
      }
    >
      {loadError ? (
        <ErrorState message={loadError} onRetry={reload} />
      ) : !draft ? (
        <LoadingState />
      ) : (
        <RoleFields draft={draft} onChange={setDraft} isDefault={isDefault} onDefault={makeDefault} />
      )}
      {defaultError && <ErrorState message={defaultError} />}
    </Dialog>
  );
}

function RoleFields({
  draft,
  onChange,
  isDefault,
  onDefault,
}: {
  draft: RoleDraft;
  onChange: (d: RoleDraft) => void;
  isDefault: boolean;
  onDefault: (on: boolean) => void;
}) {
  const set = <K extends keyof RoleDraft>(key: K, value: RoleDraft[K]) => onChange({ ...draft, [key]: value });
  return (
    <>
      <TextField label="Name" required value={draft.name} onChange={(e) => set("name", e.target.value)} />
      <Switch label="Default role for new spaces" checked={isDefault} onChange={onDefault} />
      <TextField
        label="Description"
        hint="Agents read this to decide when to use the role."
        value={draft.description}
        onChange={(e) => set("description", e.target.value)}
      />
      <TextArea
        label="Instructions"
        mono
        rows={8}
        value={draft.prompt}
        onChange={(e) => set("prompt", e.target.value)}
      />
      <div className="ms-field-pair">
        <Select
          label="Model"
          options={optionsWith(MODELS, draft.model)}
          value={draft.model}
          onChange={(v) => set("model", v)}
        />
        <Select
          label="Permission mode"
          hint="What it may do without asking."
          options={optionsWith(MODES, draft.permissionMode)}
          value={draft.permissionMode}
          onChange={(v) => set("permissionMode", v)}
        />
      </div>
      <ToolsField tools={draft.tools} onChange={(t) => set("tools", t)} />
    </>
  );
}

/**
 * The tools a role may use: all of them, or only the groups ticked. A group the file names only
 * some tools of shows part-ticked and says which; ticking it adds the rest. Tools outside the
 * groups are kept.
 */
function ToolsField({ tools, onChange }: { tools: string[] | null; onChange: (t: string[] | null) => void }) {
  const id = useId();
  const pick = (group: string[], picked: string[]) =>
    onChange([...(tools ?? []).filter((t) => !group.includes(t)), ...picked]);
  return (
    <fieldset className="ms-field ms-tools">
      <legend>Tools</legend>
      <label>
        <input type="checkbox" checked={!tools} onChange={(e) => onChange(e.currentTarget.checked ? null : [])} />
        All tools
      </label>
      {tools && (
        <div className="ms-tool-groups">
          {TOOL_GROUPS.map((g, i) => {
            const { picked, whole, partly } = groupState(g, tools);
            const said = partly ? `${id}-${i}` : undefined;
            return (
              <TickAll
                key={g.label}
                label={g.label}
                all={g.tools}
                picked={picked}
                whole={whole}
                describedBy={said}
                onChange={(next) => pick(g.tools, next)}
              >
                <span>
                  {g.label}{" "}
                  {partly && (
                    <span id={said} className="ms-row-detail">
                      {partly}
                    </span>
                  )}
                </span>
              </TickAll>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}
