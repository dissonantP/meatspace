import type { BadRole, Role } from "@meatspace/shared";
import { useState } from "react";
import { deleteRole, useRoles } from "../roles";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { RowMark } from "../ui/RowMark";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { useClaudeFolder } from "./api";
import { Panel } from "./Panel";
import { RoleDialog } from "./RoleDialog";

/** What's open over the list: a role's dialog (or New role's), or the question before deleting one. */
type Open = { edit: Role | BadRole | "new" } | { remove: Role | BadRole };

/** Admin › Roles: the user's Claude agents, the default one starred. */
export function RolesSection() {
  const { list: roles, error, refresh } = useRoles();
  const folder = useClaudeFolder();
  const [open, setOpen] = useState<Open>();
  const close = () => {
    setOpen(undefined);
    refresh();
  };

  return (
    <>
      <Panel path={folder && `${folder}/agents/`}>
        {error ? (
          <ErrorState message={error} onRetry={refresh} />
        ) : !roles ? (
          <LoadingState />
        ) : (
          <>
            {roles.length === 0 && <EmptyState label="No roles" />}
            {roles.map((r) => (
              <Row
                key={r.id}
                icons={
                  "error" in r ? (
                    <Icon name="alert" label="Doesn't parse" />
                  ) : (
                    <RowMark on={!!r.default} glyph="star" label="Default role" />
                  )
                }
                muted={"error" in r}
                onOpen={() => setOpen({ edit: r })}
              >
                {"error" in r ? r.id : r.name}
              </Row>
            ))}
          </>
        )}
        <Row icons={<Icon name="plus" />} muted onOpen={() => setOpen({ edit: "new" })}>
          New role
        </Row>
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
