import type { HostInfo } from "@meatspace/shared";
import { useMachineNeeds } from "../overview/overview";
import { StatusMark } from "../ui/StatusMark";

/** A host's status in words: connected, not connected (with why, if it failed), or not checked yet. */
export const hostStatusText = (host: HostInfo) =>
  host.asleep
    ? "Asleep"
    : host.connected
      ? "Connected"
      : host.error
        ? "Not connected"
        : host.client
          ? "Connecting…"
          : "Not checked";

/** A host's status in a row's leading slot. */
export function HostStatus({ host }: { host: HostInfo }) {
  const { short } = useMachineNeeds(host.name);
  const label = short ? `${hostStatusText(host)}: ${short}` : hostStatusText(host);
  return <StatusMark tone={short || host.error ? "bad" : host.connected ? "ok" : "unknown"} label={label} />;
}
