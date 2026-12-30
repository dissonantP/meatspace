import { ListRow } from "../admin/ListRow";
import { NewButton, Panel } from "../admin/Panel";
import { navigate } from "../route";
import type { Spaces } from "../spaces/spaces";
import { useTasks } from "../tasks/tasks";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { useFlows } from "./api";
import { FlowMarks, useFlowActions } from "./FlowActions";

const open = (id: string) => navigate({ view: "admin", section: "workflows", item: id });

/** Admin › Workflows: the list; a row opens the workflow in the editor. */
export function FlowsSection({ spaces }: { spaces: Spaces }) {
  const { list: flows, error, refresh } = useFlows();
  const { tasks } = useTasks();
  const actions = useFlowActions({ spaces, onCreated: open, onChanged: () => void refresh() });

  return (
    <>
      <Panel title="Your workflows" action={<NewButton label="New workflow" onClick={actions.create} />}>
        {!flows ? (
          error ? (
            <ErrorState message={error} onRetry={refresh} />
          ) : (
            <LoadingState />
          )
        ) : (
          <>
            {flows.length === 0 && <EmptyState label="No workflows yet" />}
            {flows.map((f) => (
              <ListRow
                key={f.id}
                title={f.name}
                onOpen={() => open(f.id)}
                menu={actions.menu(f)}
                actions={<FlowMarks flow={f} tasks={tasks} />}
                name={f.name}
              />
            ))}
          </>
        )}
      </Panel>
      {actions.dialogs}
    </>
  );
}
