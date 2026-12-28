import type { Environment } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { deleteEnvironment, retryEnvironment, useEnvironments } from "../environments";
import { isMeatspaceHost } from "../meatspaceHost";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { StateIndicator } from "../ui/State";
import { ErrorState } from "../ui/StatePatterns";
import "./environment.css";

const STEPS = {
  creating: "Creating it…",
  installing: "Installing the client…",
  connecting: "Connecting…",
  ready: "Ready",
  failed: "Failed",
  deleting: "Deleting it…",
} as const;

export const stepText = ({ state, deleteFailed }: Environment) => (deleteFailed ? "Delete failed" : STEPS[state]);

/** What its commands said. Laid out from the bottom (environment.css), so the newest line is the one in view. */
function Said({ text }: { text: string }) {
  return (
    <pre className="ms-env-said">
      <code>{text}</code>
    </pre>
  );
}

const WORKING = ["creating", "installing", "connecting", "deleting"];

/**
 * Where an environment stands: the step, what its commands last said, and once one failed, what can be done. Without
 * `onDelete` it can't be deleted from here.
 */
export function EnvironmentProgress({
  environment,
  onDelete,
  onChange,
}: {
  environment: Environment;
  onDelete?: (() => void) | undefined;
  onChange: () => void;
}) {
  const { name, state, said, error, deleteFailed } = environment;
  const [failure, setFailure] = useState<string>();
  const [forgetting, setForgetting] = useState(false);
  const run = (act: () => Promise<unknown>) => {
    setFailure(undefined);
    act().then(onChange, (e) => setFailure(errorText(e)));
  };
  const spaced = environment.spaces.length > 0;
  return (
    <div className="ms-env" role="status">
      <div className={state === "failed" ? "ms-env-step ms-env-failed" : "ms-env-step"}>
        {WORKING.includes(state) && <StateIndicator state="working" />} <strong>{name}</strong> ·{" "}
        {error ?? stepText(environment)}
      </div>
      {said && <Said text={said} />}
      {state !== "ready" && state !== "deleting" && (
        <div className="ms-env-actions">
          {state === "failed" && (
            <button type="button" className="primary" onClick={() => run(() => retryEnvironment(name))}>
              Try again
            </button>
          )}
          {onDelete && (
            <button type="button" onClick={onDelete}>
              {spaced ? "Delete space and environment" : "Delete"}
            </button>
          )}
          {deleteFailed && (
            <button type="button" onClick={() => setForgetting(true)}>
              Forget
            </button>
          )}
        </div>
      )}
      {failure && <ErrorState message={failure} />}
      {forgetting && (
        <ConfirmDelete
          name={name}
          verb="Forget"
          what="If it still exists, it keeps costing."
          onDelete={async () => {
            await deleteEnvironment(name, true);
            setForgetting(false);
            onChange();
          }}
          onClose={() => setForgetting(false)}
        />
      )}
    </div>
  );
}

type Props = { host: string | undefined; onDelete: () => void };

/** On a space whose environment isn't ready: how that stands. Nothing for any other space. */
export function EnvironmentStatus({ host, onDelete }: Props) {
  if (!host || isMeatspaceHost(host)) return null;
  return <OfHost host={host} onDelete={onDelete} />;
}

function OfHost({ host, onDelete }: { host: string; onDelete: () => void }) {
  const [settled, setSettled] = useState(false);
  const { value, refresh } = useEnvironments(settled);
  const environment = value?.environments.find((e) => e.name === host);
  const quiet = !!value && (!environment || environment.state === "ready");
  if (quiet !== settled) setSettled(quiet);
  if (!environment || environment.state === "ready") return null;
  return <EnvironmentProgress environment={environment} onDelete={onDelete} onChange={() => void refresh()} />;
}
