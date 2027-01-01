import {
  type AgentSession,
  FinishedAgents,
  SessionWork,
  type WorkflowAgent,
  type WorkflowRun,
  type WorkStatus,
} from "@meatspace/shared";
import { useEffect, useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { reloadIfNewBuild } from "../shell/serverNotice";
import { Icon } from "../ui/Icon";
import type { IconName } from "../ui/icons";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { usePolled } from "../usePolled";
import { ExpandRow } from "./ExpandRow";
import { StopButton } from "./StopButton";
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
const parseFinished = (body: unknown) => FinishedAgents.parse(body);
const workUrl = (spaceId: string) => `/api/spaces/${encodeURIComponent(spaceId)}/agent/work`;

/** The space's running workflows and subagents, polled, with why the last read failed. */
export function useSessionWork(spaceId: string) {
  const { value, error, refresh } = usePolled(workUrl(spaceId), parse, POLL_MS);
  // An answer this page can't read may be from a newer server.
  useEffect(() => {
    if (error) void reloadIfNewBuild();
  }, [error]);
  return { work: value, error, refresh };
}

/** "3 of 5 done", with how many run, wait or stalled. `done` counts finished ones that aren't in `statuses`. */
export function progressText(statuses: WorkStatus[], done = 0): string {
  const count = (s: WorkStatus) => statuses.filter((x) => x === s).length;
  const parts = [`${done + count("done")} of ${done + statuses.length} done`];
  if (count("running")) parts.push(`${count("running")} running`);
  if (count("waiting")) parts.push(`${count("waiting")} waiting`);
  if (count("stalled")) parts.push(`${count("stalled")} stalled`);
  if (count("stopped")) parts.push(`${count("stopped")} stopped`);
  return parts.join(", ");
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

/** The subagents the background-work list doesn't show already (it lists by launch call), so none shows twice. */
export function unlisted<T extends { toolUseId?: string }>(subagents: T[], session: AgentSession | undefined): T[] {
  const listed = new Set(session?.backgroundWork?.map((w) => w.id));
  return subagents.filter((s) => !s.toolUseId || !listed.has(s.toolUseId));
}

/** The task ids of the workflow runs the list shows, which the background-work list leaves out. */
export function listedTaskIds(work: SessionWork | undefined): Set<string> {
  return new Set((work?.workflows ?? []).flatMap((r) => (r.taskId ? [r.taskId] : [])));
}

export const StatusIcon = ({ status }: { status: WorkStatus }) => (
  <span className={`ms-work-${status}`} title={status}>
    <Icon name={ICON[status]} />
  </span>
);

const AgentRow = ({ agent: a }: { agent: WorkflowAgent }) => (
  <ExpandRow
    icon={<StatusIcon status={a.status} />}
    title={a.phase ? `${a.phase}: ${a.label}` : a.label}
    label={agentLabel(a.label, a.phase)}
    body={a.result && <div className="ms-work-result">{a.result}</div>}
  />
);

/** A run's finished agents, read when opened and again when more finish (`done` changes). */
function Finished({ spaceId, runId, done }: { spaceId: string; runId: string; done: number }) {
  const url = `${workUrl(spaceId)}/${encodeURIComponent(runId)}?done=${done}`;
  const { list, error, refresh } = useList(url, parseFinished);
  if (error) return <ErrorState message="Couldn’t read the finished agents." onRetry={() => void refresh()} />;
  return list?.map((a) => <AgentRow key={a.id} agent={a} />);
}

function Run({ spaceId, run, onStop }: { spaceId: string; run: WorkflowRun; onStop?: () => void }) {
  const name = shortName(run.name) ?? run.id;
  const progress = progressText(
    run.agents.map((a) => a.status),
    run.done,
  );
  return (
    <ExpandRow
      icon={<StatusIcon status={run.status} />}
      title={`Claude Code run: ${run.name ?? run.id}`}
      label={`Claude Code run: ${name}${run.phase ? ` · ${run.phase}` : ""} · ${progress}`}
      actions={onStop && <StopButton label="Stop background work" onClick={onStop} />}
      body={
        <>
          {run.agents.map((a) => (
            <AgentRow key={a.id} agent={a} />
          ))}
          {run.done > 0 && (
            <ExpandRow
              icon={<StatusIcon status="done" />}
              label={`${run.done} done`}
              body={<Finished spaceId={spaceId} runId={run.id} done={run.done} />}
            />
          )}
        </>
      }
    />
  );
}

/** The space's running workflows and subagents (from Claude Code's transcripts), one row each, above the composer. */
export function SessionWorkList({
  spaceId,
  sessionWork: { work, error: readError, refresh },
  session,
}: {
  spaceId: string;
  sessionWork: ReturnType<typeof useSessionWork>;
  session: AgentSession | undefined;
}) {
  const [error, setError] = useState<string>();
  const unread = readError && <ErrorState message="Couldn’t read the running agents." onRetry={() => void refresh()} />;
  if (!work) return unread ? <div className="ms-work">{unread}</div> : null;
  if (work.unavailable)
    return (
      <div className="ms-work ms-work-unavailable">
        <Row muted>{work.unavailable}</Row>
      </div>
    );
  const runs = work.workflows;
  const subagents = unlisted(work.subagents, session);
  if (!runs.length && !subagents.length && !unread) return null;
  const stop = () => {
    setError(undefined);
    spaceAgentApi(spaceId)
      .cancel()
      .catch((e) => setError(errorText(e)));
  };
  return (
    <div className="ms-work" role="status">
      {unread}
      {runs.map((run) => (
        <Run key={run.id} spaceId={spaceId} run={run} onStop={run.taskId ? stop : undefined} />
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
