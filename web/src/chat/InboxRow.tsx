import { briefingBody, FROM_AGENTS, type InboxKind, whatOfAutoReport } from "@meatspace/shared";
import type { IconName } from "../ui/icons";
import { entryText } from "./inboxEntries";
import { TextRow } from "./TextRow";
import "./inbox-row.css";

const ICONS: Record<InboxKind, IconName> = {
  report: "reportup",
  auto_report: "reportup",
  task: "clock",
  task_output: "clock",
  brief: "send",
  message: "send",
  briefing: "layers",
  user: "send",
  script: "send",
  workflow: "layers",
  site: "globe",
  tracker: "queued",
  linked: "send",
};

/**
 * An inbox entry delivered to the agent, in place of the prompt it went as: who it's from and its
 * text, open if it's another agent's, else (a task, a script) its first line, opening to the whole.
 * Meatspace's own report on a child goes without the child's id, which is for the agent. A briefing
 * is a Briefing row.
 */
export function InboxRow({ kind, name, text }: { kind?: InboxKind; name: string; text: string }) {
  if (kind === "briefing") return <BriefingRow briefing={text} />;
  const shown = entryText(kind, kind === "auto_report" ? whatOfAutoReport(text) : text);
  // Another agent's words show whole; a task's prompt, a script's and the like open on request.
  const agents = FROM_AGENTS.has(kind);
  return (
    <TextRow
      className={agents ? "ms-inbox-row ms-agent-msg" : "ms-inbox-row"}
      icon={kind ? ICONS[kind] : "send"}
      name={name}
      text={shown}
      defaultOpen={agents}
      foreign={kind === "linked"}
    />
  );
}

/** A briefing on the agent's subspaces, on top of a prompt or from its inbox, as one row. */
export function BriefingRow({ briefing }: { briefing: string }) {
  return <TextRow className="ms-inbox-row" icon="layers" name="Briefing" text={briefingBody(briefing)} />;
}
