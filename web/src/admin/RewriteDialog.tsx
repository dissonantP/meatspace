import type { RewriteEstimate, RewriteStatus } from "@meatspace/shared";
import { useEffect, useState } from "react";
import { errorText } from "../api";
import { MODELS } from "../roles";
import { POLL_MS } from "../spaces/spaces";
import { Dialog } from "../ui/Dialog";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { getEstimate, getRewrite, startRewrite } from "./reporting";

const count = (n: number) => n.toLocaleString();
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

/**
 * Rewrite summaries: first what it would take (the estimate), then, on Rewrite, its progress until
 * it's done. Opened while one runs, it shows that one's progress.
 */
export function RewriteDialog({ onClose }: { onClose: () => void }) {
  const [estimate, setEstimate] = useState<RewriteEstimate>();
  const [status, setStatus] = useState<RewriteStatus>();
  const [error, setError] = useState<string>();
  const load = () => {
    setError(undefined);
    Promise.all([getEstimate(), getRewrite()]).then(
      ([e, s]) => {
        setEstimate(e);
        if (s.running) setStatus(s);
      },
      (e) => setError(errorText(e)),
    );
  };
  useEffect(load, []);
  // While it runs, its progress is read again every so often.
  const running = !!status?.running;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => getRewrite().then(setStatus, () => {}), POLL_MS);
    return () => clearInterval(timer);
  }, [running]);
  const start = () => startRewrite().then(setStatus, (e) => setError(errorText(e)));

  const body = error ? (
    <ErrorState message={error} onRetry={load} />
  ) : status ? (
    <Progress status={status} />
  ) : !estimate ? (
    <LoadingState />
  ) : (
    <dl className="ms-estimate">
      <dt>Model</dt>
      <dd>{MODELS[estimate.model] ?? estimate.model}</dd>
      <dt>Sessions</dt>
      <dd>{count(estimate.sessions)}</dd>
      <dt>Log lines</dt>
      <dd>{count(estimate.logLines)}</dd>
      <dt>LLM calls</dt>
      <dd>{count(estimate.calls)}</dd>
      <dt>Tokens</dt>
      <dd>≈ {compact.format(estimate.tokens)}</dd>
    </dl>
  );
  if (status || error || !estimate)
    return (
      <Dialog title="Rewrite summaries" narrow onClose={onClose}>
        {body}
      </Dialog>
    );
  return (
    <Dialog
      title="Rewrite summaries"
      narrow
      primary="Rewrite"
      primaryDisabled={estimate.calls === 0}
      onPrimary={() => void start()}
      onClose={onClose}
    >
      {body}
    </Dialog>
  );
}

function Progress({ status: { running, done, total, error } }: { status: RewriteStatus }) {
  if (error) return <ErrorState message={`Stopped after ${done} of ${total}: ${error}`} />;
  if (!running) return <p className="ms-dialog-text">{count(total)} summaries rewritten.</p>;
  return (
    <div className="ms-rewrite-progress" role="status">
      <progress max={total || 1} value={done} aria-label="Summaries rewritten" />
      <span>
        Rewriting summaries… {count(done)} of {count(total)}
      </span>
    </div>
  );
}
