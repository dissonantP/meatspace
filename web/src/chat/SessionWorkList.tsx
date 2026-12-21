import { type AgentSession, SessionWork, type WorkStatus } from "@meatspace/shared";
import { Icon } from "../ui/Icon";
import type { IconName } from "../ui/icons";
import { Row } from "../ui/Row";
import { usePolled } from "../usePolled";
import { ExpandRow } from "./ExpandRow";
import "./session-work.css";

const ICON: Record<WorkStatus, IconName> = { running: "doing", done: "done", stalled: "alert", stopped: "alert" };
const POLL_MS = 5_000;
const parse = (body: unknown) => SessionWork.parse(body);

/** "3 of 5 done", with how many run or stalled. */
export function progressText(statuses: WorkStatus[]): string {
  const count = (s: WorkStatus) => statuses.filter((x) => x === s).length;
  const parts = [`${count("done")} of ${statuses.length} done`];
  if (count("running")) parts.push(`${count("running")} running`);
  if (count("stalled")) parts.push(`${count("stalled")} stalled`);
  if (count("stopped")) parts.push(`${count("stopped")} stopped`);
  return parts.join(", ");
}

/** The phase the run is in: that of its newest unfinished agent, else of its last. */
export function currentPhase(agents: { phase?: string; status: WorkStatus }[]): string | undefined {
  const open = agents.filter((a) => a.status !== "done");
  return (open.at(-1) ?? agents.at(-1))?.phase;
}

/** The subagents the background-work list above doesn't show already (it lists by launch call), so none shows twice. */
export function unlisted<T extends { toolUseId?: string }>(subagents: T[], session: AgentSession | undefined): T[] {
  const listed = new Set(session?.backgroundWork?.map((w) => w.id));
  return subagents.filter((s) => !s.toolUseId || !listed.has(s.toolUseId));
}

const StatusIcon = ({ status }: { status: WorkStatus }) => (
  <span className={`ms-work-${status}`} title={status}>
    <Icon name={ICON[status]} />
  </span>
);

/** The space's workflow runs and subagents (from Claude Code's transcripts), under the background work, which lists the running background subagents itself. */
export function SessionWorkList({ spaceId, session }: { spaceId: string; session: AgentSession | undefined }) {
  const { value: work } = usePolled(`/api/spaces/${encodeURIComponent(spaceId)}/agent/work`, parse, POLL_MS);
  if (!work) return null;
  if (work.unavailable) return <div className="ms-work">{<Row muted>{work.unavailable}</Row>}</div>;
  const subagents = unlisted(work.subagents, session);
  if (!work.workflows.length && !subagents.length) return null;
  return (
    <div className="ms-work" role="status">
      {work.workflows.map((run) => {
        const phase = currentPhase(run.agents);
        return (
          <ExpandRow
            key={run.id}
            icon={<StatusIcon status={run.status} />}
            title={run.id}
            label={`Workflow: ${run.name ?? run.id}${phase ? ` · ${phase}` : ""} · ${progressText(run.agents.map((a) => a.status))}`}
            body={run.agents.map((a) => (
              <ExpandRow
                key={a.id}
                icon={<StatusIcon status={a.status} />}
                label={`${a.phase ? `${a.phase}: ` : ""}${a.label}`}
                body={a.result && <div className="ms-work-result">{a.result}</div>}
              />
            ))}
          />
        );
      })}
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
    </div>
  );
}
