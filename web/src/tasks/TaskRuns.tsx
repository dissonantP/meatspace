import { useEffect, useRef, useState } from "react";
import { Markdown } from "../ui/Markdown";
import { Row } from "../ui/Row";
import { StateIndicator } from "../ui/State";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { StatusMark, type StatusTone } from "../ui/StatusMark";
import { when } from "../ui/time";
import { type Run, useRuns } from "./tasks";

const TONES: Record<Exclude<Run["outcome"], "running">, StatusTone> = { ok: "ok", failed: "bad", skipped: "off" };

/** How a run went: a running one has the working state's dot. */
export function RunMark({ outcome }: { outcome: Run["outcome"] }) {
  return outcome === "running" ? (
    <span className="ms-icon">
      <StateIndicator state="working" dot />
    </span>
  ) : (
    <StatusMark tone={TONES[outcome]} label={outcome} />
  );
}

/** How long a run took (or has taken so far), e.g. "4s", "2m 14s", "1h 3m". */
function duration(run: Run): string {
  const s = Math.round(((run.ended ? Date.parse(run.ended) : Date.now()) - Date.parse(run.at)) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/**
 * The task's past runs, newest first: each a row with how it went, when and for how long, which
 * opens to its output: an agent's reply drawn as in the chat, a `command`'s as it printed it. `openNewest` opens the
 * newest one and brings it into view.
 */
export function TaskRuns({
  id,
  version,
  command,
  openNewest,
}: {
  id: string;
  version: unknown;
  command?: boolean;
  openNewest?: boolean;
}) {
  const { runs, error } = useRuns(id, version);
  const [opened, setOpened] = useState<number>();
  const newest = useRef<HTMLDivElement>(null);
  // The newest that ran, as Last run in the table means it; a skipped one never did.
  const first = runs?.find((r) => r.outcome !== "skipped")?.seq;

  // Once, as the runs first arrive.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the first load decides.
  useEffect(() => {
    if (openNewest && first !== undefined) setOpened(first);
  }, [first === undefined]);
  // Into view once it's open, its output with it.
  useEffect(() => {
    if (openNewest && opened === first) newest.current?.scrollIntoView({ block: "nearest" });
  }, [openNewest, opened, first]);

  return (
    <section className="ms-task-runs" aria-label="Runs">
      <h3>Runs</h3>
      {error ? (
        <ErrorState message={error} />
      ) : !runs ? (
        <LoadingState />
      ) : !runs.length ? (
        <EmptyState label="No runs yet" />
      ) : (
        runs.map((run) => {
          const open = opened === run.seq;
          const body = run.error || run.output;
          const plain = [run.error, command && run.output].filter(Boolean).join("\n\n");
          return (
            <div key={run.seq} ref={run.seq === first ? newest : undefined} className="ms-task-run">
              <Row
                icons={<RunMark outcome={run.outcome} />}
                expanded={body ? open : undefined}
                onOpen={body ? () => setOpened(open ? undefined : run.seq) : undefined}
              >
                {`${when(run.at)} · ${run.outcome}`}
                {run.outcome !== "skipped" && <span className="ms-task-note"> · {duration(run)}</span>}
                {run.exitCode != null && <span className="ms-task-note"> · exit {run.exitCode}</span>}
              </Row>
              {open && plain && <pre className="ms-task-output">{plain}</pre>}
              {open && !command && run.output && <Markdown className="ms-task-reply" text={run.output} styled />}
            </div>
          );
        })
      )}
    </section>
  );
}
