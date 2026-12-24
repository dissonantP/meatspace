import { useState } from "react";
import { useFlows } from "../flows/api";
import { NewFlowDialog } from "../flows/FlowDialogs";
import type { Spaces } from "../spaces/spaces";
import { Icon, IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { type OpenTask, TasksTable } from "./TasksTable";
import { useRunWorkflow } from "./useRunWorkflow";

/**
 * A space's Workflows tab: the workflows, each to run now in the space's chat, schedule or edit, then
 * the space's schedules. `onEdit` opens a workflow's editor in this pane.
 */
export function WorkflowsTab({
  spaces,
  spaceId,
  onEdit,
}: {
  spaces: Spaces;
  spaceId: string;
  onEdit: (id: string) => void;
}) {
  const { list: flows, error, refresh } = useFlows();
  const dialog = useState<OpenTask>();
  const [, openTask] = dialog;
  const [creating, setCreating] = useState(false);
  const { run, running, runError } = useRunWorkflow(spaceId);

  return (
    <div className="ms-workflows">
      <section aria-label="Run a workflow">
        {error ? (
          <ErrorState message={error} onRetry={refresh} />
        ) : !flows ? (
          <LoadingState />
        ) : (
          flows.map((f) => (
            <Row
              key={f.id}
              icons={<Icon name="layers" />}
              onOpen={() => onEdit(f.id)}
              actions={
                <>
                  <IconButton
                    name="play"
                    label={`Run ${f.name} now`}
                    className="ghost"
                    disabled={running}
                    onClick={() => void run(f.id)}
                  />
                  <IconButton
                    name="clock"
                    label={`Schedule ${f.name}`}
                    className="ghost"
                    onClick={() => openTask({ workflow: f })}
                  />
                </>
              }
            >
              {f.name}
            </Row>
          ))
        )}
        {runError && <ErrorState message={runError} />}
        <Row icons={<Icon name="plus" />} muted onOpen={() => setCreating(true)}>
          New workflow
        </Row>
      </section>
      <section aria-label="Scheduled">
        <h2>Scheduled</h2>
        <TasksTable spaces={spaces} spaceId={spaceId} dialog={dialog} />
      </section>
      {creating && <NewFlowDialog onCreated={onEdit} onClose={() => setCreating(false)} />}
    </div>
  );
}
