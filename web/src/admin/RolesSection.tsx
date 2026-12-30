import type { BadRole, Role } from "@meatspace/shared";
import { useState } from "react";
import { deleteRole, useRoles } from "../roles";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { RowMark } from "../ui/RowMark";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { Status } from "../ui/Status";
import { useClaudeFolder } from "./api";
import { ListRow } from "./ListRow";
import { NewButton, Panel } from "./Panel";
import { RoleDialog } from "./RoleDialog";
import { useLinkedItem } from "./useLinkedItem";

/** What's open over the list: a role's dialog (or New role's), or the question before deleting one. */
type Open = { edit: Role | BadRole | "new" } | { remove: Role | BadRole };

/** Admin › Roles: the user's Claude agents, the default one starred. */
export function RolesSection({ item }: { item?: string | undefined }) {
  const { list: roles, error, refresh } = useRoles();
  const folder = useClaudeFolder();
  const [open, setOpen] = useState<Open>();
  useLinkedItem(
    item,
    roles?.find((r) => r.id === item),
    (edit) => setOpen({ edit }),
  );
  const close = () => {
    setOpen(undefined);
    refresh();
  };

  return (
    <>
      <Panel
        title="Your roles"
        path={folder && `${folder}/agents/`}
        action={<NewButton label="New role" onClick={() => setOpen({ edit: "new" })} />}
      >
        {error ? (
          <ErrorState message={error} onRetry={refresh} />
        ) : !roles ? (
          <LoadingState />
        ) : (
          <>
            {roles.length === 0 && <EmptyState label="No roles" />}
            {roles.map((r) => (
              <ListRow
                key={r.id}
                icons={<RowMark on={!("error" in r) && !!r.default} glyph="star" label="Default role" />}
                title={"error" in r ? r.id : r.name}
                muted={"error" in r}
                onOpen={() => setOpen({ edit: r })}
                name={"error" in r ? r.id : r.name}
                detail={"error" in r ? undefined : r.description}
                status={"error" in r && <Status kind="bad" word="Broken" />}
              />
            ))}
          </>
        )}
      </Panel>
      {open && "edit" in open && (
        <RoleDialog
          role={open.edit === "new" ? undefined : open.edit}
          onDelete={(r) => setOpen({ remove: r })}
          onClose={close}
        />
      )}
      {open && "remove" in open && (
        <ConfirmDelete
          name={"error" in open.remove ? open.remove.id : open.remove.name}
          onDelete={async () => {
            await deleteRole(open.remove.id, open.remove.version);
            close();
          }}
          onClose={close}
        />
      )}
    </>
  );
}
