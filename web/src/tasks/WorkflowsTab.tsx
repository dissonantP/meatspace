import type { TaskView } from "@meatspace/shared";
import { useState } from "react";
import { useFlows } from "../flows/api";
import { ManualMark, NO_FLOWS, useFlowActions } from "../flows/FlowActions";
import type { Spaces } from "../spaces/spaces";
import { Icon, IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { ScheduledNotice } from "./ScheduledNotice";
import { type OpenTask, TasksTable } from "./TasksTable";
import { useRunWorkflow } from "./useRunWorkflow";

/**
 * A space's Workflows tab: the workflows, each to run now in the space's chat, schedule, edit, rename,
 * copy or delete, then the space's schedules. `onEdit` opens a workflow's editor in this pane.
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
  const actions = useFlowActions({ spaces, onCreated: onEdit, onChanged: () => void refresh() });
  const [scheduled, setScheduled] = useState<TaskView>();
  const { run, running, runError } = useRunWorkflow(spaceId);

  return (
    <div className="ms-workflows">
      <section aria-label="Run a workflow">
        {/* Above the list, where it shows however long that is. */}
        {runError && <ErrorState message={runError} />}
        {scheduled && <ScheduledNotice task={scheduled} onDismiss={() => setScheduled(undefined)} />}
        {flows?.length === 0 && <EmptyState label={NO_FLOWS} />}
        {!flows ? (
          error ? (
            <ErrorState message={error} onRetry={refresh} />
          ) : (
            <LoadingState />
          )
        ) : (
          flows.map((f) => (
            <Row
              key={f.id}
              icons={<Icon name="layers" />}
              onOpen={() => onEdit(f.id)}
              menu={actions.menu(f)}
              actions={
                <>
                  <ManualMark flow={f} />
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
        <Row icons={<Icon name="plus" />} muted onOpen={actions.create}>
          New workflow
        </Row>
      </section>
      <section aria-label="Scheduled">
        <h2>Scheduled</h2>
        <TasksTable spaces={spaces} spaceId={spaceId} dialog={dialog} onCreated={setScheduled} />
      </section>
      {actions.dialogs}
    </div>
  );
}
