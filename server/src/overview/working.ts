import { isReady, type Need, type Working } from "@meatspace/shared";
import type { Facts } from "./facts";
import { listed, plural } from "./words";

/** How the machines are: a tick only when each is connected or asleep. */
function machineLine({ machines, plainHosts }: Facts): Working | undefined {
  if (!machines.length && !plainHosts.length) return undefined;
  const connected = machines.filter((m) => m.info.connected);
  const asleep = machines.filter((m) => m.info.asleep && !m.info.connected);
  const away = machines.filter((m) => !m.info.connected && !m.info.asleep);
  const detail = [
    machines.length && `${connected.length} of ${machines.length} connected`,
    asleep.length && `${listed(asleep.map((m) => m.info.name))} asleep`,
    away.length && `${listed(away.map((m) => m.info.name))} offline`,
    plainHosts.length &&
      `${plainHosts.length > 3 ? plural(plainHosts.length, "machine") : listed(plainHosts)} not checked`,
  ].filter(Boolean);
  return { label: "Machines", detail: detail.join(" · "), ok: !away.length && !plainHosts.length };
}

/** What was looked at and works; nothing is said of what the list above already has. */
export function working(facts: Facts, needs: Need[]): Working[] {
  const lines: Working[] = [];
  const has = (start: string) => needs.some((n) => n.id === start || n.id.startsWith(`${start}:`));
  const machines = machineLine(facts);
  if (machines) lines.push(machines);
  const ready = (facts.clis ?? []).filter(isReady);
  if (ready.length && !has("login") && !has("login-ending"))
    lines.push({ label: "Agent CLIs", detail: `logged in on ${facts.here}`, ok: true });
  const n = facts.notifications;
  if (n && !has("notifications") && Object.values(n.events).some(Boolean))
    lines.push({
      label: "Notifications",
      detail: n.notifier === "device" ? `on for ${plural(n.pushDevices, "device")}` : "set up for Pushover",
      ok: true,
    });
  const { background } = facts;
  // Another machine's login is only known once something was written there.
  if (background && !background.problem && (background.host === facts.here ? ready.length : true))
    lines.push({ label: "Summaries", detail: `written on ${background.host}`, ok: background.host === facts.here });
  const sharing = facts.machines.filter((m) => m.info.sharedInstructions);
  const inStep = sharing.filter((m) => {
    const { connected, shared } = m.info;
    return connected && !!shared?.at && !shared.error && !shared.kept?.length;
  });
  if (inStep.length && inStep.length === sharing.length)
    lines.push({ label: "Copied files", detail: `up to date on ${plural(inStep.length, "machine")}`, ok: true });
  return lines;
}
