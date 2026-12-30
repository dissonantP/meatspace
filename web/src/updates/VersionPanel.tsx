import { type Need, UpdateInfo } from "@meatspace/shared";
import { useEffect, useState } from "react";
import { ToCopy } from "../admin/MachineStatus";
import { Panel } from "../admin/Panel";
import { api, errorText, putJson } from "../api";
import { Switch } from "../ui/Field";
import { RawDetails } from "../ui/RawDetails";
import { ErrorState } from "../ui/StatePatterns";
import { usePolled } from "../usePolled";
import { UpdateButton } from "./UpdateButton";
import "./updates.css";

const parse = (body: unknown) => UpdateInfo.parse(body);
/** While an update runs, and otherwise. */
const POLL_MS = { running: 3000, idle: 30_000 };

const BY_HAND = "git pull --ff-only\nOPENUI_TELEMETRY_DISABLED=1 npm ci\nnpm run build";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
const time = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function useUpdateInfo() {
  const [running, setRunning] = useState(false);
  const polled = usePolled("/api/updates", parse, running ? POLL_MS.running : POLL_MS.idle);
  const now = polled.value?.run?.state === "running";
  if (now !== running) setRunning(now);
  return polled;
}

type Props = {
  update: ReturnType<typeof useUpdateInfo>;
  /** The list's own entry for it, which then has the button. */
  need: Need | undefined;
};

/** Admin › Overview: the version that runs, whether there's a newer one, and how to get it. */
export function VersionPanel({ update: { value, error, refresh }, need }: Props) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  // The list's button starts an update too, which takes its entry off the list: read again then.
  const listed = !!need;
  useEffect(() => void (listed || refresh()), [listed, refresh]);
  if (!value) return error ? <ErrorState message={error} onRetry={() => void refresh()} /> : null;
  const { kind, running, newer, problem, said, run, check, checkedAt } = value;
  if (kind === "none" || !running) return null;
  const attempt = (request: () => Promise<unknown>) => {
    setBusy(true);
    setFailed(undefined);
    request()
      .then(refresh, (e) => setFailed(errorText(e)))
      .finally(() => setBusy(false));
  };
  const updating = run?.state === "running";
  const offered = kind !== "developed";
  const updated = run?.state === "done" && run.from !== undefined;
  return (
    <Panel title="Meatspace version">
      <div className="ms-version">
        <p>
          {updated ? `Updated on ${day(run.startedAt)}. ` : ""}Running <code>{running.commit}</code> from{" "}
          {day(running.date)}.
          {kind === "developed" && " This install was set up with deploy.sh, so run that to update it."}
        </p>
        {updating && <p role="status">{run.step}… The page comes back by itself after the restart.</p>}
        {run?.state === "failed" && !need && <ErrorState message="The update didn't finish." />}
        {run?.state === "failed" && (
          // The list's own entry for it has what went wrong in a sentence already.
          <RawDetails text={[!need && run.error, run.output].filter(Boolean).join("\n\n")} />
        )}
        {offered && !updating && (
          <>
            <p>
              {newer
                ? `A newer one from ${day(newer.date)} is available.`
                : checkedAt
                  ? "Nothing newer was found."
                  : "Not checked yet."}
            </p>
            {checkedAt && <p className="ms-row-detail">Checked {time(checkedAt)}</p>}
          </>
        )}
        {problem && !updating && <ErrorState message={problem} />}
        {!updating && <RawDetails text={said} />}
        {kind === "by-hand" && newer && (
          <ToCopy label="Run these in the checkout, then restart Meatspace" text={BY_HAND} />
        )}
        {offered && !updating && (
          <div className="ms-version-actions">
            {kind === "button" && newer && !need && <UpdateButton started={() => void refresh()} />}
            <button
              type="button"
              disabled={busy}
              onClick={() => attempt(() => api("/api/updates/check", { method: "POST" }))}
            >
              {busy ? "Checking…" : "Check now"}
            </button>
          </div>
        )}
        {failed && <ErrorState message={failed} />}
        {offered && (
          <Switch
            label="Check for newer versions daily"
            checked={check}
            onChange={(on) => attempt(() => putJson("/api/updates/settings", { check: on }))}
          />
        )}
      </div>
    </Panel>
  );
}
