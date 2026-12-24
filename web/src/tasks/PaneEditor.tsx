import type { FlowSummary, TaskView } from "@meatspace/shared";
import { type ComponentProps, useState } from "react";
import { FlowEditor } from "../flows/FlowEditor";
import { IconButton } from "../ui/Icon";
import { ErrorState } from "../ui/StatePatterns";
import { ScheduledNotice } from "./ScheduledNotice";
import { TaskDialog } from "./TaskDialog";
import { useRunWorkflow } from "./useRunWorkflow";

type Props = Omit<ComponentProps<typeof FlowEditor>, "actions"> & { spaceId: string };

/** The editor in a space's Workflows tab, with Run now and Schedule for that space. */
export function PaneEditor({ spaceId, ...editor }: Props) {
  const { run, running, runError } = useRunWorkflow(spaceId);
  const [scheduling, setScheduling] = useState<FlowSummary>();
  const [scheduled, setScheduled] = useState<TaskView>();
  return (
    <>
      <FlowEditor
        {...editor}
        spaceId={spaceId}
        notices={
          <>
            {runError && <ErrorState message={runError} />}
            {scheduled && <ScheduledNotice task={scheduled} onDismiss={() => setScheduled(undefined)} />}
          </>
        }
        actions={(flow) => (
          <>
            <IconButton
              name="play"
              label={`Run ${flow.name} now`}
              className="ghost"
              disabled={running}
              onClick={() => void run(flow.id)}
            />
            <IconButton
              name="clock"
              label={`Schedule ${flow.name}`}
              className="ghost"
              onClick={() => setScheduling(flow)}
            />
          </>
        )}
      />
      {scheduling && (
        <TaskDialog
          spaces={editor.spaces}
          newIn={spaceId}
          workflow={scheduling}
          onCreated={setScheduled}
          onClose={() => setScheduling(undefined)}
        />
      )}
    </>
  );
}
