import { Panel } from "../admin/Panel";
import { navigate } from "../route";
import type { Spaces } from "../spaces/spaces";
import { useTasks } from "../tasks/tasks";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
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
      <Panel>
        <Row icons={<Icon name="plus" />} muted onOpen={actions.create}>
          New workflow
        </Row>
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
              <Row
                key={f.id}
                icons={<Icon name="layers" />}
                onOpen={() => open(f.id)}
                menu={actions.menu(f)}
                actions={<FlowMarks flow={f} tasks={tasks} />}
              >
                {f.name}
              </Row>
            ))}
          </>
        )}
      </Panel>
      {actions.dialogs}
    </>
  );
}
