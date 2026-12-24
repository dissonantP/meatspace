import type { FlowSummary } from "@meatspace/shared";
import { useState } from "react";
import { Panel } from "../admin/Panel";
import { navigate } from "../route";
import { Icon } from "../ui/Icon";
import { RenameDialog } from "../ui/RenameDialog";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { flowName, renameFlow, useFlows } from "./api";
import { DeleteFlowDialog, NewFlowDialog } from "./FlowDialogs";

/** What's open over the list: naming a new workflow or a copy, renaming one, or asking before deleting one. */
type Open = { create: FlowSummary | "new" } | { rename: FlowSummary } | { remove: FlowSummary };

const open = (id: string) => navigate({ view: "admin", section: "workflows", item: id });

/** Admin › Workflows: the list; a row opens the workflow in the editor. */
export function FlowsSection() {
  const { list: flows, error, refresh } = useFlows();
  const [dialog, setDialog] = useState<Open>();
  const close = () => {
    setDialog(undefined);
    refresh();
  };

  return (
    <>
      <Panel>
        {error ? (
          <ErrorState message={error} onRetry={refresh} />
        ) : !flows ? (
          <LoadingState />
        ) : (
          <>
            {flows.length === 0 && <EmptyState label="No workflows" />}
            {flows.map((f) => (
              <Row
                key={f.id}
                icons={<Icon name="layers" />}
                onOpen={() => open(f.id)}
                menu={[
                  { label: "Rename", icon: "pencil", onSelect: () => setDialog({ rename: f }) },
                  { label: "Duplicate", icon: "copy", onSelect: () => setDialog({ create: f }) },
                  { label: "Delete", icon: "trash", danger: true, onSelect: () => setDialog({ remove: f }) },
                ]}
              >
                {f.name}
              </Row>
            ))}
          </>
        )}
        <Row icons={<Icon name="plus" />} muted onOpen={() => setDialog({ create: "new" })}>
          New workflow
        </Row>
      </Panel>
      {dialog && "create" in dialog && (
        <NewFlowDialog from={dialog.create === "new" ? undefined : dialog.create} onCreated={open} onClose={close} />
      )}
      {dialog && "rename" in dialog && (
        <RenameDialog
          title={`Rename ${dialog.rename.name}`}
          name={dialog.rename.name}
          format={flowName}
          onRename={(name) => renameFlow(dialog.rename.id, dialog.rename.version, name)}
          onClose={close}
        />
      )}
      {dialog && "remove" in dialog && <DeleteFlowDialog flow={dialog.remove} onDeleted={close} onClose={close} />}
    </>
  );
}
