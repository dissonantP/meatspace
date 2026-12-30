import { type DeliveredEntry, type InboxKind, plainReply, withoutMarkers } from "@meatspace/shared";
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
  tracker: "Task started",
  linked: "Another Meatspace",
};

/** The space whose agent an entry is from (or, for a report Meatspace posted, is about), if it's listed. */
export const senderSpace = (entry: DeliveredEntry, spaceOf: (id: string) => Space | undefined) =>
  entry.kind !== "user" && entry.fromSpace ? spaceOf(entry.fromSpace) : undefined;

/** Who an entry is from, by name: the space, the task, or else what kind of entry it is. */
export const senderName = (entry: DeliveredEntry, spaceOf: (id: string) => Space | undefined) =>
  senderSpace(entry, spaceOf)?.name ??
  entry.taskName ??
  (entry.kind === "script" && entry.sender ? `Script: ${entry.sender}` : entry.sender) ??
  KIND_LABELS[entry.kind];

/**
 * Who the prompt an entry went as says it's from, from its first line (the server's `promptFor`): its space's name,
 * or for one on another machine, which machine. None if the sender was already gone.
 */
export const nameInPrompt = (prompt: string) =>
  /^\[Meatspace inbox, entry [^\]]*\] (?:A (?:brief|message|report) from (?:your manager, )?|Meatspace reports on )(.+?) \(agent [^)\s]+\)/.exec(
    prompt,
  )?.[1];

/** The kinds that aren't an agent's words, so what looks like styling in them was meant as it's written. */
const NOT_BY_AGENTS = new Set<InboxKind | undefined>([
  undefined,
  "user",
  "script",
  "site",
  "task",
  "workflow",
  "tracker",
]);

/** An entry's text as its row shows it. */
export const entryText = (kind: InboxKind | undefined, text: string) =>
  NOT_BY_AGENTS.has(kind) ? withoutMarkers(text) : plainReply(text);
