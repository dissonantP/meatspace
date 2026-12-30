import type { FlowSummary } from "@meatspace/shared";
import { useState } from "react";
import type { Spaces } from "../spaces/spaces";
import type { MenuItem } from "../ui/Menu";
import { RenameDialog } from "../ui/RenameDialog";
import { changeFlow, flowName } from "./api";
import { DeleteFlowDialog, NewFlowDialog } from "./FlowDialogs";
import { FlowSettingsDialog } from "./FlowSettingsDialog";
import "./flows.css";

/** What's open over the view: naming a new workflow or a copy, renaming one, or asking before deleting one. */
type Open =
  | { create: FlowSummary | "new" }
  | { rename: FlowSummary }
  | { settings: FlowSummary }
  | { remove: FlowSummary };

/**
 * A workflow's Settings, Rename, Duplicate and Delete, and New workflow, with their dialogs, wherever workflows
 * show. `onCreated` gets a new workflow or copy; `onChanged` follows any dialog closing.
 */
export function useFlowActions({
  spaces,
  spaceId,
  onCreated,
  onChanged,
  onDeleted,
}: {
  spaces: Spaces;
  /** The space they're shown in, which a new workflow or copy then counts as made in. */
  spaceId?: string | undefined;
  onCreated: (id: string) => void;
  onChanged?: () => void;
  onDeleted?: () => void;
}) {
  const [open, setOpen] = useState<Open>();
  const close = () => {
    setOpen(undefined);
    onChanged?.();
  };

  /** `extra` goes before Delete. */
  const menu = (flow: FlowSummary, extra: MenuItem[] = []): MenuItem[] => [
    { label: "Settings", icon: "settings", onSelect: () => setOpen({ settings: flow }) },
    { label: "Rename", icon: "pencil", onSelect: () => setOpen({ rename: flow }) },
    { label: "Duplicate", icon: "copy", onSelect: () => setOpen({ create: flow }) },
    ...extra,
    { label: "Delete", icon: "trash", danger: true, onSelect: () => setOpen({ remove: flow }) },
  ];

  const dialogs = open && (
    <>
      {"create" in open && (
        <NewFlowDialog
          from={open.create === "new" ? undefined : open.create}
          spaceId={spaceId}
          onCreated={onCreated}
          onClose={close}
        />
      )}
      {"rename" in open && (
        <RenameDialog
          title={`Rename ${open.rename.name}`}
          name={open.rename.name}
          format={flowName}
          onRename={(name) => changeFlow(open.rename.id, open.rename.version, { name })}
          onClose={close}
        />
      )}
      {"settings" in open && <FlowSettingsDialog flow={open.settings} onClose={close} />}
      {"remove" in open && (
        <DeleteFlowDialog
          spaces={spaces}
          flow={open.remove}
          onDeleted={() => {
            close();
            onDeleted?.();
          }}
          onClose={close}
        />
      )}
    </>
  );

  return { menu, create: () => setOpen({ create: "new" }), dialogs };
}

/** What the list says when there are none. */
export const NO_FLOWS =
  "No workflows yet. A workflow is steps you draw for an agent to follow; every space shares them.";

/** Marks, in a list, a workflow from another machine and one Claude doesn't start by itself. */
export const FlowMarks = ({ flow }: { flow: FlowSummary }) => (
  <>
    {flow.fromHost && (
      <span className="ms-flow-manual" title="An agent there wrote it. Open and save it to use it elsewhere">
        From {flow.fromHost}
      </span>
    )}
    {flow.autoStart === false && (
      <span className="ms-flow-manual" title="Claude doesn't start it by itself">
        Manual
      </span>
    )}
  </>
);
