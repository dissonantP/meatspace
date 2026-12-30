import { type FlowSummary, SpaceWorkflows, type TaskView } from "@meatspace/shared";
import { useState } from "react";
import { api, errorText } from "../api";
import { useFlows } from "../flows/api";
import { FLOWS_ABOUT, FlowMarks, NO_FLOWS, useFlowActions } from "../flows/FlowActions";
import { useBackStep } from "../route";
import type { Spaces } from "../spaces/spaces";
import { Icon, IconButton } from "../ui/Icon";
import type { MenuItem } from "../ui/Menu";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { usePolled } from "../usePolled";
import { ScheduledNotice } from "./ScheduledNotice";
import { type OpenTask, TasksTable } from "./TasksTable";
import { useTasks } from "./tasks";
import { useRunWorkflow } from "./useRunWorkflow";

const parseUsed = (body: unknown) => SpaceWorkflows.parse(body);

/** How often the space's list is read again, so what its agent or a schedule uses shows. */
const POLL_MS = 3000;

const NONE_USED = "This space doesn't use any workflows yet. Run or schedule one from All workflows to add it.";

/**
 * A space's Workflows tab: the workflows the space uses (or, from "All workflows", every one), each
 * to run now in the space's chat, schedule, edit, rename, copy or delete, then the space's
 * schedules. `onEdit` opens a workflow's editor in this pane.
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
  const url = `/api/spaces/${encodeURIComponent(spaceId)}/workflows`;
  const used = usePolled(url, parseUsed, POLL_MS);
  const all = useBackStep(`all-workflows:${spaceId}`);
  const { tasks } = useTasks();
  const dialog = useState<OpenTask>();
  const [, openTask] = dialog;
  const reread = () => void Promise.all([refresh(), used.refresh()]);
  const actions = useFlowActions({ spaces, spaceId, onCreated: onEdit, onChanged: reread });
  const [scheduled, setScheduled] = useState<TaskView>();
  const { run, running, runError } = useRunWorkflow(spaceId);
  const [removeError, setRemoveError] = useState<string>();

  const remove = (id: string) =>
    void api(`${url}/${encodeURIComponent(id)}`, { method: "DELETE" })
      .then(() => {
        setRemoveError(undefined);
        return used.refresh();
      })
      .catch((e) => setRemoveError(errorText(e)));
  /** Taking one off the space's list; a scheduled one stays on it while it is. */
  const removal = (id: string): MenuItem[] =>
    !all.open && used.value?.some((u) => u.id === id && !u.scheduled)
      ? [{ label: "Remove from this space", icon: "x", onSelect: () => remove(id) }]
      : [];
  const shown = all.open ? flows : used.value && flows?.filter((f) => used.value?.some((u) => u.id === f.id));
  const loadError = error ?? (all.open ? undefined : used.error);

  const row = (f: FlowSummary) => (
    <Row
      key={f.id}
      icons={<Icon name="layers" />}
      onOpen={() => onEdit(f.id)}
      menu={actions.menu(f, removal(f.id))}
      actions={
        <>
          <FlowMarks flow={f} tasks={tasks} />
          <IconButton
            name="play"
            label={`Run ${f.name} now`}
            className="ghost"
            disabled={running}
            onClick={() => void run(f.id).then(used.refresh)}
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
  );

  return (
    <div className="ms-workflows">
      <section aria-label="Run a workflow">
        {all.open && (
          <header className="ms-workflows-head">
            <IconButton name="back" label="Back" className="ghost" onClick={all.leave} />
            <h2>All workflows</h2>
          </header>
        )}
        <p className="ms-workflows-about">{FLOWS_ABOUT}</p>
        {/* Above the list, where it shows however long that is. */}
        {runError && <ErrorState message={runError} />}
        {removeError && <ErrorState message={removeError} />}
        {scheduled && <ScheduledNotice task={scheduled} onDismiss={() => setScheduled(undefined)} />}
        <Row icons={<Icon name="plus" />} muted onOpen={actions.create}>
          New workflow
        </Row>
        {flows?.length === 0 && <EmptyState label={NO_FLOWS} />}
        {!!flows?.length && shown?.length === 0 && <EmptyState label={NONE_USED} />}
        {!shown ? loadError ? <ErrorState message={loadError} onRetry={reread} /> : <LoadingState /> : shown.map(row)}
        {!all.open && !!flows?.length && (
          <Row icons={<Icon name="right" />} muted onOpen={all.enter}>
            All workflows
          </Row>
        )}
      </section>
      <section aria-label="Scheduled">
        <h2>Scheduled</h2>
        <TasksTable
          spaces={spaces}
          spaceId={spaceId}
          dialog={dialog}
          onWorkflow={onEdit}
          onCreated={(task) => {
            setScheduled(task);
            void used.refresh();
          }}
        />
      </section>
      {actions.dialogs}
    </div>
  );
}
