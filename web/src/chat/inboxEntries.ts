import type { DeliveredEntry, InboxKind } from "@meatspace/shared";
import type { Space } from "../spaces/spaces";

/** Who an entry is from when it isn't from you, a space that's listed (yet) or a task. */
const KIND_LABELS: Record<InboxKind, string> = {
  user: "You",
  brief: "Brief",
  message: "Message",
  report: "Report",
  auto_report: "Report",
  briefing: "Briefing",
  task: "Task",
  task_output: "Task output",
  script: "Script",
  workflow: "Workflow",
  site: "Site",
};

/** The space whose agent an entry is from (or, for a report Meatspace posted, is about), if it's listed. */
export const senderSpace = (entry: DeliveredEntry, spaceOf: (id: string) => Space | undefined) =>
  entry.kind !== "user" && entry.fromSpace ? spaceOf(entry.fromSpace) : undefined;

/** Who an entry is from, by name: the space, the task, or else what kind of entry it is. */
export const senderName = (entry: DeliveredEntry, spaceOf: (id: string) => Space | undefined) =>
  senderSpace(entry, spaceOf)?.name ??
  entry.taskName ??
  (entry.sender && `Script: ${entry.sender}`) ??
  KIND_LABELS[entry.kind];
