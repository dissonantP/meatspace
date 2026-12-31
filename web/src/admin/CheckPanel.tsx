import type { HostCheck, HostInfo } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { StatusMark } from "../ui/StatusMark";
import { CliRow } from "./CliRow";
import { HostStatus, hostError, hostStatusText, hostStopped } from "./HostStatus";
import { checkHost } from "./hosts";

export type Status = { text: string; tone: "ok" | "bad" | "unknown" };

type Props = {
  host: HostInfo;
  /** More than the host itself says of how it's doing. */
  status?: Status;
  beforeCheck?: () => Promise<void>;
};

/**
 * The host's status, with Check: it starts the host's agent if it isn't running and finds its
 * agent CLIs, which it lists once it has run.
 */
export function CheckPanel({ host, status, beforeCheck }: Props) {
  const [checked, setChecked] = useState<HostCheck>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  // A machine with the client is read again all the time, so what's passed in is newer than the check.
  const shown = host.client ? host : (checked?.host ?? host);
  const check = async () => {
    setChecking(true);
    setError(undefined);
    try {
      await beforeCheck?.();
      setChecked(await checkHost(host.name));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setChecking(false);
    }
  };
  const stopped = hostStopped(shown);
  return (
    <div className="ms-host-check">
      {/* What's wrong can be long, so it wraps. */}
      <div className="ms-whole-rows">
        <Row
          muted={stopped}
          icons={status ? <StatusMark tone={status.tone} label={status.text} /> : <HostStatus host={shown} />}
          actions={
            <button type="button" disabled={checking} onClick={() => void check()}>
              {checking ? "Checking…" : "Check"}
            </button>
          }
        >
          {status?.text ?? hostStatusText(shown)}
        </Row>
      </div>
      {stopped ? (
        <p className="ms-row-detail">{hostError(shown)}</p>
      ) : (
        shown.error && <ErrorState message={hostError(shown) ?? ""} />
      )}
      {checked?.clis.map((cli) => (
        <CliRow key={cli.id} cli={cli} />
      ))}
      {checked?.clisError && <ErrorState message={checked.clisError} />}
      {error && <ErrorState message={error} />}
    </div>
  );
}
