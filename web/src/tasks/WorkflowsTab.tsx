import type { FlowSummary } from "@meatspace/shared";
import { useState } from "react";
import { errorText, postJson } from "../api";
import { useFlows } from "../flows/api";
import { NewFlowDialog } from "../flows/FlowDialogs";
import { navigate } from "../route";
import type { Spaces } from "../spaces/spaces";
import { Icon, IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { type OpenTask, TasksTable } from "./TasksTable";

const edit = (id: string) => navigate({ view: "admin", section: "workflows", item: id });

/**
 * A space's Workflows tab: the workflows, each to run now in the space's chat, schedule or edit, then
 * the space's schedules.
 */
export function WorkflowsTab({ spaces, spaceId }: { spaces: Spaces; spaceId: string }) {
  const { list: flows, error, refresh } = useFlows();
  const dialog = useState<OpenTask>();
  const [, openTask] = dialog;
  const [creating, setCreating] = useState(false);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string>();

  const run = async (flow: FlowSummary) => {
    setRunning(true);
    setRunError(undefined);
    try {
      await postJson(`/api/spaces/${encodeURIComponent(spaceId)}/workflows/${encodeURIComponent(flow.id)}/run`, {});
      // Where it runs.
      navigate({ view: "space", space: spaceId, tab: "chat" });
    } catch (e) {
      setRunError(errorText(e));
    }
    setRunning(false);
  };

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
              onOpen={() => edit(f.id)}
              actions={
                <>
                  <IconButton
                    name="play"
                    label={`Run ${f.name} now`}
                    className="ghost"
                    disabled={running}
                    onClick={() => void run(f)}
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
      {creating && <NewFlowDialog onCreated={edit} onClose={() => setCreating(false)} />}
    </div>
  );
}
