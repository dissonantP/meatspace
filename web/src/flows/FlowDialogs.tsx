import { type FlowSummary, TaskViewList } from "@meatspace/shared";
import type { Spaces } from "../spaces/spaces";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { RenameDialog } from "../ui/RenameDialog";
import { useList } from "../useList";
import { createFlow, deleteFlow, flowName } from "./api";
import { deleteWarning } from "./deleteWarning";

const parseTasks = (body: unknown) => TaskViewList.parse(body);

/** Names a new workflow (a copy of `from`, if given), creates it and hands on its id. */
export function NewFlowDialog({
  from,
  spaceId,
  onCreated,
  onClose,
}: {
  from?: FlowSummary;
  spaceId?: string | undefined;
  onCreated: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <RenameDialog
      title={from ? `Duplicate ${from.name}` : "New workflow"}
      action="Create"
      name=""
      initial={from ? `${from.name}-copy` : ""}
      format={flowName}
      onRename={async (name) => onCreated((await createFlow(name, from?.id, spaceId)).id)}
      onClose={onClose}
    />
  );
}

/** Asks before deleting a workflow, naming the schedules that run it: they fail once it's gone. */
export function DeleteFlowDialog({
  spaces,
  flow,
  onDeleted,
  onClose,
}: {
  spaces: Spaces;
  flow: FlowSummary;
  onDeleted: () => void;
  onClose: () => void;
}) {
  const { list: tasks } = useList("/api/tasks", parseTasks);
  return (
    <ConfirmDelete
      name={flow.name}
      what={
        tasks
          ? deleteWarning(flow.id, tasks, (id) => spaces.space(id)?.name)
          : "Deletes it from every space. Checking its schedules…"
      }
      onDelete={async () => {
        await deleteFlow(flow.id, flow.version);
        onDeleted();
      }}
      onClose={onClose}
    />
  );
}
