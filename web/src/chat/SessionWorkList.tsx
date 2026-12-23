import { type AgentSession, SessionWork, type WorkflowRun, type WorkStatus } from "@meatspace/shared";
import { useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { Icon, IconButton } from "../ui/Icon";
import type { IconName } from "../ui/icons";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { usePolled } from "../usePolled";
import { ExpandRow } from "./ExpandRow";
import "./session-work.css";

const ICON: Record<WorkStatus, IconName> = {
  running: "doing",
  waiting: "clock",
  done: "done",
  stalled: "alert",
  stopped: "alert",
};
const POLL_MS = 5_000;
const parse = (body: unknown) => SessionWork.parse(body);

/** The space's workflow runs and subagents, polled. */
export function useSessionWork(spaceId: string) {
  return usePolled(`/api/spaces/${encodeURIComponent(spaceId)}/agent/work`, parse, POLL_MS).value;
}

/** "3 of 5 done", with how many run, wait or stalled. */
export function progressText(statuses: WorkStatus[]): string {
  const count = (s: WorkStatus) => statuses.filter((x) => x === s).length;
  const parts = [`${count("done")} of ${statuses.length} done`];
  if (count("running")) parts.push(`${count("running")} running`);
  if (count("waiting")) parts.push(`${count("waiting")} waiting`);
  if (count("stalled")) parts.push(`${count("stalled")} stalled`);
  if (count("stopped")) parts.push(`${count("stopped")} stopped`);
  return parts.join(", ");
}

/** The phase the run is in: that of its newest running agent, else of its newest unfinished one, else of its last. */
export function currentPhase(agents: { phase?: string; status: WorkStatus }[]): string | undefined {
  const open = agents.filter((a) => a.status !== "done");
  return (open.findLast((a) => a.status === "running") ?? open.at(-1) ?? agents.at(-1))?.phase;
}

/** A short name from a workflow's long launch summary: its first clause, cut at a word. */
export function shortName(summary: string | undefined, max = 40): string | undefined {
  const first = summary?.split(/;|\s[-–—]\s|:\s/)[0]?.trim();
  if (!first) return undefined;
  if (first.length <= max) return first;
  const cut = first.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1))}…`;
}

/** An agent's label without the phase it repeats ("audit:Apify" under Audit becomes "Apify"). */
export function agentLabel(label: string, phase: string | undefined): string {
  if (!phase) return label;
  const m = new RegExp(`^${phase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:\\s*(.+)$`, "i").exec(label);
  return m?.[1] ?? label;
}

/** What's still going: finished work (its results are in the chat) drops off. */
export function active<T extends { status: WorkStatus }>(items: T[]): T[] {
  return items.filter((i) => i.status === "running");
}

/** The subagents the background-work list doesn't show already (it lists by launch call), so none shows twice. */
export function unlisted<T extends { toolUseId?: string }>(subagents: T[], session: AgentSession | undefined): T[] {
  const listed = new Set(session?.backgroundWork?.map((w) => w.id));
  return subagents.filter((s) => !s.toolUseId || !listed.has(s.toolUseId));
}

/** The task ids of the workflow runs the list shows, which the background-work list leaves out. */
export function listedTaskIds(work: SessionWork | undefined): Set<string> {
  return new Set(active(work?.workflows ?? []).flatMap((r) => (r.taskId ? [r.taskId] : [])));
}

const StatusIcon = ({ status }: { status: WorkStatus }) => (
  <span className={`ms-work-${status}`} title={status}>
    <Icon name={ICON[status]} />
  </span>
);

function Run({ run, onStop }: { run: WorkflowRun; onStop?: () => void }) {
  const phase = currentPhase(run.agents);
  const name = shortName(run.name) ?? run.id;
  return (
    <ExpandRow
      icon={<StatusIcon status={run.status} />}
      title={run.name ?? run.id}
      label={`${name}${phase ? ` · ${phase}` : ""} · ${progressText(run.agents.map((a) => a.status))}`}
      actions={onStop && <IconButton name="stop" label="Stop background work" className="ghost" onClick={onStop} />}
      body={run.agents.map((a) => (
        <ExpandRow
          key={a.id}
          icon={<StatusIcon status={a.status} />}
          title={a.phase ? `${a.phase}: ${a.label}` : a.label}
          label={agentLabel(a.label, a.phase)}
          body={a.result && <div className="ms-work-result">{a.result}</div>}
        />
      ))}
    />
  );
}

/** The space's running workflows and subagents (from Claude Code's transcripts), one row each, above the composer. */
export function SessionWorkList({
  spaceId,
  work,
  session,
}: {
  spaceId: string;
  work: SessionWork | undefined;
  session: AgentSession | undefined;
}) {
  const [error, setError] = useState<string>();
  if (!work) return null;
  if (work.unavailable) return <div className="ms-work">{<Row muted>{work.unavailable}</Row>}</div>;
  const runs = active(work.workflows);
  const subagents = unlisted(active(work.subagents), session);
  if (!runs.length && !subagents.length) return null;
  const stop = () => {
    setError(undefined);
    spaceAgentApi(spaceId)
      .cancel()
      .catch((e) => setError(errorText(e)));
  };
  return (
    <div className="ms-work" role="status">
      {runs.map((run) => (
        <Run key={run.id} run={run} onStop={run.taskId ? stop : undefined} />
      ))}
      {subagents.length > 0 && (
        <ExpandRow
          icon="layers"
          label={`Subagents: ${progressText(subagents.map((s) => s.status))}`}
          body={subagents.map((s) => (
            <Row key={s.id} icons={<StatusIcon status={s.status} />}>
              {s.description}
            </Row>
          ))}
        />
      )}
      {error && <ErrorState message={error} />}
    </div>
  );
}
