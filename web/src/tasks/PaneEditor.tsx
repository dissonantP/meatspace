import { type ComponentProps, useState } from "react";
import { useFlows } from "../flows/api";
import { FlowEditor } from "../flows/FlowEditor";
import type { Spaces } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { ErrorState } from "../ui/StatePatterns";
import { TaskDialog } from "./TaskDialog";
import { useRunWorkflow } from "./useRunWorkflow";

type Props = Omit<ComponentProps<typeof FlowEditor>, "actions"> & { spaces: Spaces; spaceId: string };

/** The editor in a space's Workflows tab, with Run now and Schedule for that space. */
export function PaneEditor({ spaces, spaceId, ...editor }: Props) {
  const flow = useFlows().list?.find((f) => f.id === editor.id);
  const { run, running, runError } = useRunWorkflow(spaceId);
  const [scheduling, setScheduling] = useState(false);
  return (
    <>
      <FlowEditor
        {...editor}
        actions={(dirty) =>
          flow && (
            <>
              {/* Both take the saved workflow, so not while there's more to it here. */}
              {dirty && <span>Save to run</span>}
              <IconButton
                name="play"
                label={`Run ${flow.name} now`}
                className="ghost"
                disabled={dirty || running}
                onClick={() => void run(flow.id)}
              />
              <IconButton
                name="clock"
                label={`Schedule ${flow.name}`}
                className="ghost"
                disabled={dirty}
                onClick={() => setScheduling(true)}
              />
            </>
          )
        }
      />
      {runError && !editor.hidden && <ErrorState message={runError} />}
      {scheduling && flow && (
        <TaskDialog spaces={spaces} newIn={spaceId} workflow={flow} onClose={() => setScheduling(false)} />
      )}
    </>
  );
}
