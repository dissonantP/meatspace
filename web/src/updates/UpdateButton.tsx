import { UpdatePreview } from "@meatspace/shared";
import { useState } from "react";
import { api, errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { ErrorState } from "../ui/StatePatterns";

/** Starts an update of Meatspace, after saying what its restart would interrupt. */
type Props = { again?: boolean | undefined; primary?: boolean | undefined; started: () => void };

export function UpdateButton({ again, primary, started }: Props) {
  const [interrupted, setInterrupted] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const attempt = (request: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    request()
      .catch((e) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  const ask = () =>
    attempt(async () =>
      setInterrupted(UpdatePreview.parse(await (await api("/api/updates/preview")).json()).interrupted),
    );
  const start = () => {
    setInterrupted(undefined);
    attempt(async () => {
      await api("/api/updates/start", { method: "POST" });
      started();
    });
  };
  return (
    <>
      <button type="button" className={primary ? "primary" : undefined} disabled={busy} onClick={ask}>
        {again ? "Try again" : "Update"}
      </button>
      {error && <ErrorState message={error} />}
      {interrupted && (
        <Dialog title="Update Meatspace?" primary="Update" onPrimary={start} onClose={() => setInterrupted(undefined)}>
          <p className="ms-dialog-text">
            The new version is built first, then Meatspace restarts. This takes a few minutes.
          </p>
          {interrupted.length ? (
            <>
              <p className="ms-dialog-text">
                The restart would interrupt these, so it waits up to 5 minutes for them to finish:
              </p>
              <ul>
                {interrupted.map((what) => (
                  <li key={what}>{what}</li>
                ))}
              </ul>
            </>
          ) : (
            <p className="ms-dialog-text">Nothing at work now would be interrupted.</p>
          )}
        </Dialog>
      )}
    </>
  );
}
