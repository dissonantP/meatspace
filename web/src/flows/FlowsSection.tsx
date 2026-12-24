import { Panel } from "../admin/Panel";
import { navigate } from "../route";
import type { Spaces } from "../spaces/spaces";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { useFlows } from "./api";
import { ManualMark, NO_FLOWS, useFlowActions } from "./FlowActions";

const open = (id: string) => navigate({ view: "admin", section: "workflows", item: id });

/** Admin › Workflows: the list; a row opens the workflow in the editor. */
export function FlowsSection({ spaces }: { spaces: Spaces }) {
  const { list: flows, error, refresh } = useFlows();
  const actions = useFlowActions({ spaces, onCreated: open, onChanged: () => void refresh() });

  return (
    <>
      <Panel>
        {!flows ? (
          error ? (
            <ErrorState message={error} onRetry={refresh} />
          ) : (
            <LoadingState />
          )
        ) : (
          <>
            {flows.length === 0 && <EmptyState label={NO_FLOWS} />}
            {flows.map((f) => (
              <Row
                key={f.id}
                icons={<Icon name="layers" />}
                onOpen={() => open(f.id)}
                menu={actions.menu(f)}
                actions={<ManualMark flow={f} />}
              >
                {f.name}
              </Row>
            ))}
          </>
        )}
        <Row icons={<Icon name="plus" />} muted onOpen={actions.create}>
          New workflow
        </Row>
      </Panel>
      {actions.dialogs}
    </>
  );
}
