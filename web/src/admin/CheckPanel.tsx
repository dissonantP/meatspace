import type { HostCheck, HostInfo } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { CliRow } from "./CliRow";
import { HostStatus, hostStatusText } from "./HostStatus";
import { checkHost } from "./hosts";

/**
 * The host's status, with Check: it starts the host's agent if it isn't running and finds its
 * agent CLIs, which it lists once it has run.
 */
export function CheckPanel({ host, beforeCheck }: { host: HostInfo; beforeCheck?: () => Promise<void> }) {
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
  return (
    <div className="ms-host-check">
      <Row
        icons={<HostStatus host={shown} />}
        actions={
          <button type="button" disabled={checking} onClick={() => void check()}>
            {checking ? "Checking…" : "Check"}
          </button>
        }
      >
        {hostStatusText(shown)}
      </Row>
      {shown.error && <ErrorState message={shown.error} />}
      {checked?.clis.map((cli) => (
        <CliRow key={cli.id} cli={cli} />
      ))}
      {checked?.clisError && <ErrorState message={checked.clisError} />}
      {error && <ErrorState message={error} />}
    </div>
  );
}
