import type { HostInfo, Need } from "@meatspace/shared";
import { useMachineNeeds } from "../overview/overview";
import type { StatusKind } from "../ui/Status";
import { StatusMark } from "../ui/StatusMark";

/** A plain SSH machine whose agent's command ended, which is no failure. */
export const hostStopped = ({ client, connected, asleep, error }: HostInfo) =>
  !client && !connected && !asleep && error === "stopped";

/** A host's status in words: connected, not connected (with why, if it failed), stopped, or not checked yet. */
export const hostStatusText = (host: HostInfo) =>
  host.asleep
    ? "Asleep"
    : host.connected
      ? "Connected"
      : hostStopped(host)
        ? "Stopped"
        : host.error
          ? "Not connected"
          : host.client
            ? "Connecting…"
            : "Not checked";

/** Why it isn't connected: what it said, or in words what "stopped" means. */
export const hostError = ({ error }: HostInfo) =>
  error === "stopped" ? "The command that starts its agent ended" : error;

/** A host's status in a row's leading slot. */
export function HostStatus({ host }: { host: HostInfo }) {
  const { short } = useMachineNeeds(host.name);
  const label = short ? `${hostStatusText(host)}: ${short}` : hostStatusText(host);
  return (
    <StatusMark
      tone={short || (host.error && !hostStopped(host)) ? "bad" : host.connected ? "ok" : "unknown"}
      label={label}
    />
  );
}

type Said = { kind: StatusKind; word: string };

/** How a machine stands in a list's status column, from what it says of itself and what Overview says of it. */
export function machineStatus(host: HostInfo, needs: Need[], seen: boolean | undefined): Said {
  const has = (...ids: string[]) => needs.some((n) => ids.some((id) => n.id.startsWith(`${id}:`)));
  if (has("hook")) return { kind: "bad", word: "Broken" };
  if (has("send", "wake", "sleep") || needs.some((n) => n.short.endsWith(" failed")))
    return { kind: "bad", word: "Failed" };
  if (host.asleep) return { kind: "off", word: "Asleep" };
  if (!host.connected) {
    if (host.client) return { kind: "off", word: seen === false ? "Not connected yet" : "Offline" };
    if (!host.error) return { kind: "off", word: "Not tested" };
    return host.error === "stopped" ? { kind: "off", word: "Stopped" } : { kind: "bad", word: "Failed" };
  }
  if (has("client", "text-off", "code-off")) return { kind: "setup", word: "Needs setup" };
  return { kind: "ok", word: "Connected" };
}
