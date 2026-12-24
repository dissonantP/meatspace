import { type FlowSummary, TaskViewList } from "@meatspace/shared";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { RenameDialog } from "../ui/RenameDialog";
import { useList } from "../useList";
import { createFlow, deleteFlow, flowName } from "./api";

const parseTasks = (body: unknown) => TaskViewList.parse(body);

/** Names a new workflow (a copy of `from`, if given), creates it and hands on its id. */
export function NewFlowDialog({
  from,
  onCreated,
  onClose,
}: {
  from?: FlowSummary;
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
      onRename={async (name) => onCreated((await createFlow(name, from?.id)).id)}
      onClose={onClose}
    />
  );
}

/** Asks before deleting a workflow, naming the schedules that run it: they fail once it's gone. */
export function DeleteFlowDialog({
  flow,
  onDeleted,
  onClose,
}: {
  flow: FlowSummary;
  onDeleted: () => void;
  onClose: () => void;
}) {
  const { list: tasks } = useList("/api/tasks", parseTasks);
  const scheduled = tasks?.filter((t) => t.action.kind === "workflow" && t.action.workflow === flow.id) ?? [];
  const names = scheduled.map((t) => `“${t.name}”`).join(", ");
  return (
    <ConfirmDelete
      name={flow.name}
      what={
        scheduled.length
          ? `It's scheduled: ${names} will fail from now on, until deleted or set to another workflow.`
          : undefined
      }
      onDelete={async () => {
        await deleteFlow(flow.id, flow.version);
        onDeleted();
      }}
      onClose={onClose}
    />
  );
}
