import { describeHeartbeat, type FlowSummary, heartbeatOf, type TaskView } from "@meatspace/shared";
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
export const NO_FLOWS = "No workflows yet. Press New workflow to draw one; every space shares them.";

/** What a workflow is, over a list of them. */
export const FLOWS_ABOUT =
  "A workflow is a set of steps for an agent to follow. An agent can start one by itself when it fits what you asked for. One marked “Only you start it” runs only when you run it from a space’s Workflows tab, ask an agent for it by name, or put it on a schedule.";

/** When the schedules that are on run a workflow, in words, or nothing when none does. */
function scheduledFor(id: string, tasks: TaskView[]) {
  const on = tasks.filter(
    (t) => t.action.kind === "workflow" && t.action.workflow === id && t.enabled && !t.held && !t.orphaned,
  );
  const [first] = on;
  if (!first) return undefined;
  if (on.length > 1) return `On ${on.length} schedules`;
  const beat = heartbeatOf(first.schedule);
  return beat ? describeHeartbeat(beat) : "On a schedule";
}

/**
 * Badges, in a list, for a workflow from another machine, one agents don't start by themselves and one
 * that a schedule runs.
 */
export function FlowMarks({ flow, tasks = [] }: { flow: FlowSummary; tasks?: TaskView[] | undefined }) {
  const scheduled = scheduledFor(flow.id, tasks);
  const badges = [
    flow.fromHost && {
      text: `From ${flow.fromHost}`,
      title: "An agent there wrote it. Open and save it to use it elsewhere",
    },
    flow.autoStart === false && {
      text: "Only you start it",
      title: "It runs only when you run it, ask an agent for it by name, or put it on a schedule",
    },
    scheduled && { text: scheduled, title: "A schedule runs it" },
  ].filter((badge) => !!badge);
  if (!badges.length) return null;
  return (
    <span className="ms-flow-badges">
      {badges.map((badge) => (
        <span key={badge.text} className="ms-flow-badge" title={badge.title}>
          {badge.text}
        </span>
      ))}
    </span>
  );
}
